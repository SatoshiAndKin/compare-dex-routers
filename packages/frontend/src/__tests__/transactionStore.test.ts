import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keccak256 } from "viem";
import { transactionStore as transactions } from "../lib/stores/transactionStore.svelte.js";
import { comparisonStore } from "../lib/stores/comparisonStore.svelte.js";
import { walletStore } from "../lib/stores/walletStore.svelte.js";
import { formStore } from "../lib/stores/formStore.svelte.js";
import { makeQuote, makeComparison, SENDER, FROM, TO, ROUTER, deferred } from "./quote-fixture.js";

const get = vi.hoisted(() => vi.fn());
vi.mock("../lib/api.js", () => ({ apiClient: { GET: get } }));

const HASH = `0x${"a".repeat(64)}`;
const request =
  vi.fn<(args: { method: string; params?: unknown[] | object }) => Promise<unknown>>();
let allowance: bigint;
let actualChain: string;
let actualAccount: string;
function current(overrides: Parameters<typeof makeQuote>[0] = {}) {
  comparisonStore.quotes = [makeQuote(overrides)];
  comparisonStore.recommendation = comparisonStore.quotes[0]!.provider;
  const quote = comparisonStore.quotes[0]!;
  comparisonStore.params = {
    chainId: quote.chainId,
    from: quote.from,
    to: quote.to,
    amount: quote.amount,
    slippageBps: quote.slippage_bps,
    mode: quote.mode,
    sender: quote.sender ?? undefined,
  };
  return comparisonStore.quotes[0]!;
}
function sent() {
  return request.mock.calls.filter(([args]) => args.method === "eth_sendTransaction");
}
async function confirmation() {
  await vi.waitFor(() => {
    expect(transactions.swapConfirmation).not.toBeNull();
    expect(transactions.swapConfirmation?.refreshing).toBeFalsy();
  });
}

beforeEach(() => {
  comparisonStore.invalidate();
  transactions.invalidate();
  transactions.allowances = {};
  transactions.swapStatus = {};
  transactions.busy = false;
  walletStore.address = SENDER;
  walletStore.chainId = 1;
  walletStore.provider = { request };
  walletStore.walletMenuRequested = false;
  formStore.chainId = 1;
  formStore.mode = "exactIn";
  formStore.slippageBps = 50;
  formStore.sellAmount = "100";
  formStore.fromToken = { address: FROM, symbol: "USDC", decimals: 6, chainId: 1 };
  formStore.toToken = { address: TO, symbol: "USDT", decimals: 6, chainId: 1 };
  allowance = 0n;
  actualChain = "0x1";
  actualAccount = SENDER;
  get.mockReset().mockImplementation(async () => ({
    data: makeComparison({
      quotes: comparisonStore.quotes.map((quote) => ({ ...quote })),
      recommendation: comparisonStore.quotes[0]?.provider ?? null,
    }),
    response: new Response(),
  }));
  request.mockReset().mockImplementation(async ({ method, params }) => {
    switch (method) {
      case "eth_accounts":
        return [actualAccount];
      case "eth_chainId":
        return actualChain;
      case "eth_call":
        return Array.isArray(params) &&
          (params[0] as { data: string }).data.startsWith("0x70a08231")
          ? "0x5f5e100"
          : `0x${allowance.toString(16)}`;
      case "eth_getBalance":
        return "0x8ac7230489e80000";
      case "eth_gasPrice":
        return "0x4a817c800";
      case "eth_estimateGas":
        return "0x1d4c0";
      case "eth_sendTransaction":
        allowance = 2n ** 256n - 1n;
        return HASH;
      case "eth_getTransactionReceipt":
        return { status: "0x1" };
      default:
        throw new Error(`Unexpected wallet method: ${method}`);
    }
  });
});
afterEach(() => {
  transactions.cancelSwap();
  vi.restoreAllMocks();
});

describe("quote-bound wallet actions", () => {
  it.each([
    "missing",
    "already deployed",
    "deployed during estimation",
    "unexpected code",
    "rejected",
  ] as const)("handles a factory that is %s before signing", async (state) => {
    const code = "0xabcd";
    const setup = {
      to: ROUTER,
      data: "0x9876",
      contract: {
        kind: "shared" as const,
        label: "shared factory",
        address: TO,
        code_hash: keccak256(code),
        deployer_code_hash: keccak256(code),
      },
    };
    current({ execution: null, simulation_status: "not_run", wallet_setup: setup });
    await comparisonStore.compare({
      chainId: 1,
      from: FROM,
      to: TO,
      amount: "100",
      slippageBps: 50,
      mode: "exactIn",
      sender: SENDER,
    });
    const base = request.getMockImplementation()!;
    let factoryCode =
      state === "unexpected code" ? "0xffff" : state === "already deployed" ? code : "0x";
    request.mockImplementation((args) => {
      if (args.method === "eth_getCode")
        return Promise.resolve(
          Array.isArray(args.params) && args.params[0] === ROUTER ? code : factoryCode
        );
      if (args.method === "eth_sendTransaction" && state === "rejected")
        return Promise.reject(Object.assign(new Error("Rejected"), { code: 4001 }));
      if (args.method === "eth_estimateGas" && state === "deployed during estimation") {
        factoryCode = code;
        return Promise.reject(new Error("CREATE2 address already in use"));
      }
      if (args.method === "eth_getTransactionReceipt") factoryCode = code;
      return base(args);
    });
    get.mockClear();
    await transactions.setUpWallet(comparisonStore.quotes[0]!);
    expect(get).toHaveBeenCalledTimes(state === "unexpected code" || state === "rejected" ? 0 : 1);
    expect(sent().map(([args]) => args.params)).toEqual(
      state === "missing" || state === "rejected"
        ? [
            [
              {
                from: SENDER,
                chainId: "0x1",
                to: ROUTER,
                data: "0x9876",
                value: "0x0",
                gas: "0x23280",
              },
            ],
          ]
        : []
    );
    expect(walletStore.message).toContain(
      state === "unexpected code"
        ? "Unexpected code"
        : state === "rejected"
          ? "setup canceled"
          : "factory ready"
    );
  });

  it.each(["approve", "swap"] as const)(
    "%s asks for a connection without saving a transaction",
    async (action) => {
      walletStore.address = null;
      await transactions[action]("spandex", current({ sender: null, execution: null }));
      expect(walletStore.walletMenuRequested).toBe(true);
      expect(request).not.toHaveBeenCalled();
      expect(walletStore.message).toContain("fresh quote");
    }
  );
  it.each([
    "preview",
    "wrong chain",
    "wrong account",
    "wrong provider account",
    "wrong provider chain",
    "old quote",
    "changed amount",
    "changed slippage",
  ])("blocks %s before approval or swap", async (scenario) => {
    const quote = current(scenario === "preview" ? { sender: null, execution: null } : {});
    if (scenario === "wrong chain") walletStore.chainId = 8453;
    if (scenario === "wrong account") walletStore.address = ROUTER;
    if (scenario === "wrong provider account") actualAccount = ROUTER;
    if (scenario === "wrong provider chain") actualChain = "0x2105";
    if (scenario === "old quote") current();
    if (scenario === "changed amount") formStore.sellAmount = "200";
    if (scenario === "changed slippage") formStore.slippageBps = 100;
    await transactions.approve("spandex", quote);
    await transactions.swap("spandex", quote);
    expect(sent()).toEqual([]);
    expect(transactions.swapConfirmation).toBeNull();
  });
  it("uses the connected account, chain, token, and spender for approval", async () => {
    const quote = current();
    await transactions.approve("spandex", quote);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.[0].params).toEqual([
      {
        from: SENDER,
        chainId: "0x1",
        to: FROM,
        value: "0x0",
        data: `0x095ea7b3${ROUTER.slice(2).padStart(64, "0")}${"f".repeat(64)}`,
        gas: "0x23280",
        gasPrice: "0x4a817c800",
      },
    ]);
    expect(transactions.getApproveStatus(comparisonStore.quotes[0]!)).toBe("confirmed");
    expect(walletStore.messageTransaction).toEqual({ chainId: 1, hash: HASH });
  });
  it("reads allowance and skips an unnecessary approval", async () => {
    allowance = 100000000n;
    const quote = current();
    await transactions.approve("spandex", quote);
    expect(sent()).toEqual([]);
    expect(transactions.getApproveStatus(comparisonStore.quotes[0]!)).toBe("confirmed");
  });
  it("checks the allowance amount for every new quote", async () => {
    allowance = 100000000n;
    const quote = current();
    await transactions.refreshAllowance(quote);
    expect(transactions.getApproveStatus(comparisonStore.quotes[0]!)).toBe("confirmed");
    formStore.sellAmount = "200";
    const larger = current({ amount: "200", input_amount: "200", input_amount_raw: "200000000" });
    expect(transactions.getApproveStatus(larger)).toBe("idle");
  });
  it.each(["token", "spender", "sender", "chain"])(
    "does not reuse allowance after a %s change",
    async (field) => {
      allowance = 100000000n;
      await transactions.refreshAllowance(current());
      const quote = makeQuote();
      if (field === "token") {
        quote.from = ROUTER;
        quote.execution!.approval!.token = ROUTER;
        formStore.fromToken!.address = ROUTER;
      }
      if (field === "spender") quote.execution!.approval!.spender = TO;
      if (field === "sender") {
        quote.sender = TO;
        walletStore.address = TO;
      }
      if (field === "chain") {
        quote.chainId = 8453;
        formStore.chainId = 8453;
        walletStore.chainId = 8453;
      }
      expect(transactions.getApproveStatus(current(quote))).toBe("idle");
    }
  );
  it("does not allow an older allowance response to overwrite a newer read", async () => {
    const first = deferred<unknown>();
    let reads = 0;
    const base = request.getMockImplementation()!;
    request.mockImplementation((args) =>
      args.method === "eth_call" && ++reads === 1 ? first.promise : base(args)
    );
    const quote = current();
    const pending = transactions.refreshAllowance(quote);
    await vi.waitFor(() => expect(reads).toBe(1));
    allowance = 100000000n;
    await transactions.refreshAllowance(quote);
    first.resolve("0x0");
    await pending;
    expect(transactions.getApproveStatus(comparisonStore.quotes[0]!)).toBe("confirmed");
  });
  it("requires confirmation and sends only through the wallet RPC", async () => {
    allowance = 100000000n;
    const quote = current();
    const pending = transactions.swap("spandex", quote);
    await confirmation();
    expect(sent()).toEqual([]);
    transactions.confirmSwap();
    await pending;
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.[0].params).toEqual([
      {
        from: SENDER,
        chainId: "0x1",
        to: ROUTER,
        data: "0xabcdef",
        value: "0x0",
        gas: "0x23280",
        gasPrice: "0x4a817c800",
      },
    ]);
    expect(transactions.getSwapStatus(quote)).toBe("confirmed");
    expect(comparisonStore.workflowProvider).toBeNull();
    expect(walletStore.messageTransaction).toEqual({ chainId: 1, hash: HASH });
  });
  it("refreshes the selected route and sends the exact tested gas", async () => {
    allowance = 100000000n;
    const execution = makeQuote().execution!;
    const quote = current({
      execution: {
        ...execution,
        wallet_simulation: { effects: "verified", gas: "144000", gas_price: "10000000000" },
      },
    });
    const pending = transactions.swap("spandex", quote);
    await confirmation();
    transactions.confirmSwap();
    await pending;
    expect(get).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith(
      "/quote",
      expect.objectContaining({ params: { query: expect.objectContaining({ provider: "0x" }) } })
    );
    expect(request.mock.calls.some(([args]) => args.method === "eth_estimateGas")).toBe(false);
    expect(sent()[0]?.[0].params).toEqual([
      expect.objectContaining({ gas: "0x23280", gasPrice: "0x2540be400" }),
    ]);
  });

  it("sends the refreshed quote's verified access list and gas limit", async () => {
    allowance = 100000000n;
    const entries = [{ address: ROUTER, storageKeys: [`0x${"0".repeat(64)}`] }];
    const initial = current();
    const fresh = makeQuote({
      gas_used: "99000",
      execution: { ...makeQuote().execution!, access_list: { entries, gas_limit: "118800" } },
    });
    get.mockResolvedValueOnce({ data: { ...makeComparison(), quotes: [fresh] } });
    const pending = transactions.swap("spandex", initial);
    await confirmation();
    transactions.confirmSwap();
    await pending;
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.[0].params).toEqual([
      expect.objectContaining({ accessList: entries, type: "0x1", gas: "0x1d010" }),
    ]);
  });

  it("adds the normal gas margin to another provider's measured gas", async () => {
    allowance = 100000000n;
    const pending = transactions.swap("spandex", current({ gas_used: "120001" }));
    await confirmation();
    transactions.confirmSwap();
    await pending;
    expect(sent()[0]?.[0].params).toEqual([expect.objectContaining({ gas: "0x23282" })]);
  });

  it.each(["account", "chain", "form", "quote", "provider"])(
    "blocks a %s change while the confirmation is open",
    async (field) => {
      allowance = 100000000n;
      const pending = transactions.swap("spandex", current());
      await confirmation();
      if (field === "account") actualAccount = ROUTER;
      if (field === "chain") actualChain = "0x2105";
      if (field === "form") formStore.slippageBps = 100;
      if (field === "quote") comparisonStore.invalidate();
      if (field === "provider") walletStore.provider = { request: vi.fn() };
      transactions.confirmSwap();
      await pending;
      expect(sent()).toEqual([]);
    }
  );
  it("rechecks context after an allowance read before opening the wallet", async () => {
    const quote = current();
    allowance = 100000000n;
    let confirmed = false;
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (args) => {
      if (confirmed && args.method === "eth_call") {
        actualChain = "0x2105";
        return "0xffffffffffff";
      }
      return base(args);
    });
    const pending = transactions.swap("spandex", quote);
    await confirmation();
    confirmed = true;
    transactions.confirmSwap();
    await pending;
    expect(sent()).toEqual([]);
  });
  it("does not refresh or send a route that has no existing allowance", async () => {
    const quote = current();
    await transactions.swap("spandex", quote);
    expect(get).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(transactions.swapConfirmation).toBeNull();
    expect(walletStore.message).toContain("existing approvals");
  });

  it.each(["spender", "maximum spend"])(
    "uses another approved route when the best refresh changes its %s",
    async (changed) => {
      allowance = 100000000n;
      formStore.mode = "exactOut";
      formStore.receiveAmount = "100";
      const selected = current({
        mode: "exactOut",
        input_amount_raw: "98000000",
        max_input_amount_raw: "100000000",
      });
      const alternate = makeQuote({
        ...selected,
        provider: "curve",
        input_amount_raw: "99000000",
      });
      comparisonStore.quotes.push(alternate);
      const base = request.getMockImplementation()!;
      request.mockImplementation((args) => {
        const call = (args.params as { data?: string }[] | undefined)?.[0];
        if (args.method === "eth_call" && call?.data?.endsWith(TO.slice(2).toLowerCase()))
          return Promise.resolve("0x0");
        return base(args);
      });
      const fresh = makeQuote({
        ...selected,
        max_input_amount_raw: changed === "maximum spend" ? "101000000" : "100000000",
        execution: {
          ...selected.execution!,
          approval: { token: FROM, spender: changed === "spender" ? TO : ROUTER },
        },
      });
      get.mockResolvedValue({ data: makeComparison({ quotes: [fresh, alternate] }) });
      transactions.refreshRouteAllowances(comparisonStore.quotes);
      const pending = transactions.swap("0x", selected);
      await confirmation();
      expect(transactions.swapConfirmation?.quote.provider).toBe("curve");
      expect(sent()).toEqual([]);
      transactions.cancelSwap();
      await pending;
    }
  );

  it("ranks approved routes after gas even when another approved provider fails", async () => {
    allowance = 100000000n;
    const selected = current();
    const curve = makeQuote({
      provider: "curve",
      output_amount_raw: "99000000",
      gas_cost_native: "0.001",
    });
    comparisonStore.quotes.push(curve, makeQuote({ provider: "lifi" }));
    const data = makeComparison({
      quotes: [{ ...selected, gas_cost_native: "0.01" }, curve],
      gas_adjusted_rate: {
        native_raw_per_token: "1000000000000000",
        native_decimals: 18,
        token_decimals: 6,
      },
    });
    get.mockImplementation(async (_path, options) => {
      if (options.params.query.provider === "lifi") throw new Error("Provider unavailable");
      return { data };
    });
    const pending = transactions.swap("0x", selected);
    await confirmation();
    expect(transactions.swapConfirmation?.quote.provider).toBe("curve");
    expect(get).toHaveBeenCalledTimes(3);
    expect(sent()).toEqual([]);
    transactions.confirmSwap();
    await pending;
    expect(sent()).toHaveLength(1);
    const used = comparisonStore.activeQuote!;
    expect(used.provider).toBe("curve");
    expect(transactions.getSwapStatus(used)).toBe("confirmed");
  });

  it("cannot confirm early and can cancel while the quote is refreshing", async () => {
    allowance = 100000000n;
    const response = deferred<{ data: ReturnType<typeof makeComparison>; response: Response }>();
    get.mockReturnValueOnce(response.promise);
    const quote = current();
    const pending = transactions.swap("0x", quote);
    expect(transactions.swapConfirmation?.refreshing).toBe(true);
    transactions.confirmSwap();
    expect(transactions.swapConfirmation?.refreshing).toBe(true);
    await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
    transactions.cancelSwap();
    expect(get.mock.calls[0]?.[1].signal.aborted).toBe(true);
    response.resolve({ data: makeComparison(), response: new Response() });
    await pending;
    expect(transactions.swapConfirmation).toBeNull();
    expect(transactions.busy).toBe(false);
    expect(sent()).toEqual([]);
  });

  it("replaces a matching preview with a wallet quote when starting a swap", async () => {
    allowance = 100000000n;
    const preview = deferred<{ data: ReturnType<typeof makeComparison>; response: Response }>();
    get.mockReturnValueOnce(preview.promise);
    const quote = current();
    const refreshing = comparisonStore.compare(
      {
        chainId: 1,
        from: FROM,
        to: TO,
        amount: "100",
        slippageBps: 50,
        mode: "exactIn",
        sender: SENDER,
      },
      { read: () => null, decimals: 6 }
    );

    expect(transactions.canStartTrade(quote)).toBe(true);
    const pending = transactions.swap("0x", quote);
    expect(get.mock.calls[0]?.[1].params.query).toMatchObject({
      sender: SENDER,
      approvalOnly: true,
    });
    expect(get.mock.calls[0]?.[1].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(get.mock.calls[1]?.[1].params.query.sender).toBe(SENDER));

    preview.resolve({ data: makeComparison(), response: new Response() });
    await refreshing;
    await confirmation();
    transactions.cancelSwap();
    await pending;
    expect(sent()).toEqual([]);
  });

  it("cancels without a wallet prompt", async () => {
    allowance = 100000000n;
    const pending = transactions.swap("spandex", current());
    await confirmation();
    transactions.cancelSwap();
    await pending;
    expect(sent()).toEqual([]);
    expect(transactions.busy).toBe(false);
    expect(comparisonStore.workflowProvider).toBeNull();
  });
  it.each(["approve", "swap"] as const)(
    "stops after wallet rejection during %s, including obsolete saved MEV settings",
    async (action) => {
      localStorage.setItem(
        "compare-dex-settings",
        JSON.stringify({ mevEnabled: true, customRpcUrl: "https://rpc.flashbots.net" })
      );
      allowance = action === "swap" ? 100000000n : 0n;
      const base = request.getMockImplementation()!;
      request.mockImplementation((args) =>
        args.method === "eth_sendTransaction" ? Promise.reject({ code: 4001 }) : base(args)
      );
      const quote = current();
      const pending = transactions[action]("spandex", quote);
      if (action === "swap") {
        await confirmation();
        transactions.confirmSwap();
      }
      await pending;
      expect(sent()).toHaveLength(1);
      expect(request.mock.calls.some(([args]) => /sign|RawTransaction/.test(args.method))).toBe(
        false
      );
      expect(transactions.busy).toBe(false);
      expect(walletStore.message).toContain("canceled");
      expect(comparisonStore.workflowProvider).toBeNull();
      localStorage.removeItem("compare-dex-settings");
    }
  );
  it("marks a reverted receipt as failed", async () => {
    const base = request.getMockImplementation()!;
    request.mockImplementation((args) =>
      args.method === "eth_getTransactionReceipt" ? Promise.resolve({ status: "0x0" }) : base(args)
    );
    const quote = current();
    await transactions.approve("spandex", quote);
    expect(transactions.getApproveStatus(comparisonStore.quotes[0]!)).toBe("failed");
  });
  it("does not run concurrent wallet actions", async () => {
    allowance = 100000000n;
    const quote = current();
    const pending = transactions.swap("spandex", quote);
    await confirmation();
    await transactions.approve("spandex", quote);
    expect(sent()).toEqual([]);
    transactions.cancelSwap();
    await pending;
  });
  it("native token swaps do not request ERC-20 approval", async () => {
    const native = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
    formStore.fromToken = { address: native, decimals: 18, symbol: "ETH" };
    formStore.sellAmount = "0.0000000000000001";
    const quote = current({
      from: native,
      from_symbol: "ETH",
      amount: "0.0000000000000001",
      input_amount: "0.0000000000000001",
      input_amount_raw: "100",
      execution: { to: ROUTER, data: "0xab", value: "100", approval: null },
    });
    expect(transactions.getApproveStatus(comparisonStore.quotes[0]!)).toBe("confirmed");
    const pending = transactions.swap("spandex", quote);
    await confirmation();
    transactions.confirmSwap();
    await pending;
    expect(request.mock.calls.some(([args]) => args.method === "eth_call")).toBe(false);
    expect(sent()[0]?.[0].params).toEqual([expect.objectContaining({ value: "0x64" })]);
  });
  it("refreshes every provider after approval and selects the best trade with allowance", async () => {
    const quote = current({ provider: "curve" });
    const better = makeQuote({ provider: "0x", output_amount_raw: "101000000" });
    get.mockResolvedValue({ data: makeComparison({ quotes: [better, quote] }) });

    await transactions.approve("curve", quote);

    expect(get).toHaveBeenCalledTimes(1);
    const [path, options] = get.mock.calls[0]!;
    expect(path).toBe("/quote");
    expect(options.params.query.sender).toBe(SENDER);
    expect(options.params.query.provider).toBeUndefined();
    expect(comparisonStore.activeQuote?.provider).toBe("0x");
    expect(transactions.getApproveStatus(comparisonStore.activeQuote!)).toBe("confirmed");
    expect(sent()).toHaveLength(1);
  });

  it("keeps a better route requiring a new allowance as a separate choice across refreshes", async () => {
    const quote = current({ provider: "curve" });
    const better = makeQuote({
      provider: "0x",
      output_amount_raw: "101000000",
      execution: {
        ...makeQuote().execution!,
        approval: { token: FROM, spender: TO },
      },
    });
    const approved = makeQuote({ ...quote, execution: { ...quote.execution!, data: "0x1234" } });
    const wallet = request.getMockImplementation()!;
    request.mockImplementation((args) => {
      const call = (args.params as { data?: string }[] | undefined)?.[0];
      if (args.method === "eth_call" && call?.data?.endsWith(TO.slice(2).toLowerCase()))
        return Promise.resolve("0x0");
      return wallet(args);
    });
    get.mockResolvedValue({ data: makeComparison({ quotes: [better, approved] }) });
    const params = { ...comparisonStore.params! };

    await transactions.approve("curve", quote);
    await comparisonStore.compare(params);

    expect(comparisonStore.activeQuote?.execution?.data).toBe("0x1234");
    expect(comparisonStore.approvalUpgrade?.quote).toEqual(better);
    expect(sent()).toHaveLength(1);

    const pending = transactions.swap("curve", comparisonStore.activeQuote!);
    await confirmation();
    transactions.cancelSwap();
    await pending;
    expect(comparisonStore.activeQuote?.execution?.data).toBe("0x1234");
    expect(comparisonStore.approvalUpgrade?.quote).toEqual(better);

    comparisonStore.selectApprovalUpgrade();
    expect(comparisonStore.activeQuote?.execution?.approval?.spender).toBe(TO);
    expect(sent()).toHaveLength(1);
  });
  it("offers another approval when a fresh exact-output cap exceeds the allowance", async () => {
    formStore.mode = "exactOut";
    formStore.receiveAmount = "100";
    const quote = current({
      mode: "exactOut",
      input_amount_raw: "98000000",
      max_input_amount_raw: "99000000",
      execution: {
        ...makeQuote().execution!,
        wallet_simulation: { effects: "verified", gas: "144000", gas_price: "10000000000" },
      },
    });
    const refreshed = makeQuote({ ...quote, max_input_amount_raw: "100000000" });
    const wallet = request.getMockImplementation()!;
    request.mockImplementation((args) => {
      if (args.method === "eth_sendTransaction") {
        allowance = 99000000n;
        return Promise.resolve(HASH);
      }
      return wallet(args);
    });
    get.mockResolvedValue({
      data: makeComparison({ mode: "exactOut", quotes: [refreshed] }),
    });

    await transactions.approve(quote.provider, quote);

    expect(comparisonStore.activeQuote).toBeNull();
    expect(comparisonStore.approvalUpgrade?.quote).toEqual(refreshed);
    expect(sent()).toHaveLength(1);
  });
  it("keeps the selected quote usable after canceling its pending refresh", async () => {
    allowance = 100000000n;
    const quote = current({ provider: "curve" });
    const refresh = deferred<unknown>();
    get.mockReturnValueOnce(refresh.promise);
    const pending = transactions.swap("curve", quote);
    await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
    transactions.cancelSwap();
    expect(get.mock.calls[0]?.[1]?.signal.aborted).toBe(true);
    refresh.resolve({ data: makeComparison(), response: new Response() });
    await pending;
    expect(comparisonStore.activeQuote).toBe(quote);
    expect(transactions.canStartTrade(quote)).toBe(true);

    const retry = transactions.swap("curve", quote);
    await confirmation();
    transactions.cancelSwap();
    await retry;
    expect(sent()).toEqual([]);
  });
  it("confirms refreshed calldata and rejects a provider that was not requested", async () => {
    allowance = 100000000n;
    get.mockResolvedValue({
      data: makeComparison({
        quotes: [makeQuote({ execution: { to: TO, data: "0x1234", value: "0", approval: null } })],
      }),
      response: new Response(),
    });
    const quote = current();
    const pending = transactions.swap("0x", quote);
    await confirmation();
    expect(transactions.swapConfirmation?.quote.execution?.data).toBe("0x1234");
    transactions.confirmSwap();
    await pending;
    expect(sent()[0]?.[0].params).toEqual([
      expect.objectContaining({ to: TO, data: "0x1234", from: SENDER }),
    ]);
    get.mockResolvedValue({
      data: makeComparison({ quotes: [makeQuote({ provider: "curve" })], recommendation: "curve" }),
      response: new Response(),
    });
    request.mockClear();
    const selected = current();
    await transactions.swap("0x", selected);
    expect(sent()).toEqual([]);
    expect(walletStore.message).toContain("existing approvals");
    expect(comparisonStore.workflowProvider).toBe("0x");
  });
  it.each(["tokens", "gas", "unknown"])(
    "keeps prices visible and blocks %s insufficiency",
    async (problem) => {
      const base = request.getMockImplementation()!;
      request.mockImplementation((args) => {
        if (args.method === "eth_getBalance" && problem === "gas") return Promise.resolve("0x0");
        if (args.method === "eth_call" && problem === "tokens") return Promise.resolve("0x0");
        if (args.method === "eth_gasPrice" && problem === "unknown")
          return Promise.reject(new Error("Gas price unavailable"));
        return base(args);
      });
      const quote = current();
      await transactions.refreshChecks(quote);
      expect(comparisonStore.quotes).toHaveLength(1);
      expect(transactions.getCheck(quote).status).toBe("blocked");
      expect(transactions.getCheck(quote).message).toContain(
        problem === "tokens"
          ? "Insufficient USDC"
          : problem === "gas"
            ? "Insufficient gas"
            : "unavailable"
      );
      await transactions.approve("0x", quote);
      expect(sent()).toEqual([]);
    }
  );
  it("allows confirmation after the displayed quote passes 30 seconds", async () => {
    allowance = 100000000n;
    const pending = transactions.swap("0x", current());
    await confirmation();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31000);
    transactions.confirmSwap();
    await pending;
    expect(sent()).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

it("retains the selected provider and blocks a swap when its refreshed quote fails simulation", async () => {
  allowance = 100000000n;
  const quote = current({ provider: "curve" });
  get.mockResolvedValue({
    data: makeComparison({
      quotes: [
        makeQuote(),
        makeQuote({
          provider: "curve",
          simulation_status: "failed",
          execution: null,
          simulation_reason: "Swap reverted",
        }),
      ],
    }),
    response: new Response(),
  });
  await transactions.swap("curve", quote);
  expect(comparisonStore.workflowProvider).toBe("curve");
  expect(comparisonStore.activeQuote).toBeNull();
  expect(comparisonStore.quotes).toEqual([]);
  expect(comparisonStore.failures).toMatchObject([{ provider: "curve", stage: "simulation" }]);
  expect(sent()).toEqual([]);
  expect(transactions.matches(quote)).toBe(false);
});

it("blocks sending after the venue contract deadline", async () => {
  allowance = 100000000n;
  const quote = current({ execution: { ...makeQuote().execution!, deadline_timestamp: 100 } });
  const wallet = request.getMockImplementation()!;
  request.mockImplementation((args) =>
    args.method === "eth_getBlockByNumber" ? Promise.resolve({ timestamp: "0x65" }) : wallet(args)
  );
  const pending = transactions.swap("spandex", quote);
  await confirmation();
  transactions.confirmSwap();
  await pending;
  expect(sent()).toHaveLength(0);
  expect(transactions.getSwapStatus(quote)).toBe("failed");
});

it("finds a fresh route under the original spender after both zero-first approvals", async () => {
  allowance = 1n;
  const quote = current({
    provider: "Flashprofits Direct",
    execution: {
      ...makeQuote().execution!,
      approval_reset: true,
      wallet_simulation: { effects: "verified", gas: "144000", gas_price: "10000000000" },
    },
  });
  const better = makeQuote({
    ...quote,
    output_amount_raw: "101000000",
    execution: { ...quote.execution!, approval: { token: FROM, spender: TO } },
  });
  const approved = makeQuote({ ...quote, execution: { ...quote.execution!, data: "0x4321" } });
  const wallet = request.getMockImplementation()!;
  request.mockImplementation((args) => {
    const call = (args.params as { data?: string }[] | undefined)?.[0];
    if (args.method === "eth_call" && call?.data?.endsWith(TO.slice(2).toLowerCase()))
      return Promise.resolve("0x0");
    return wallet(args);
  });
  get.mockImplementation(async (_url, options) => ({
    data: makeComparison({
      quotes: [options.params.query.approvalSpender ? approved : better],
    }),
  }));

  await transactions.approve(quote.provider, quote);
  expect(sent()).toHaveLength(2);
  expect(sent()[0]?.[0].params).toEqual([
    expect.objectContaining({
      data: expect.stringMatching(/0{64}$/),
    }),
  ]);
  expect(get).toHaveBeenCalledWith(
    "/quote",
    expect.objectContaining({
      params: { query: expect.objectContaining({ approvalSpender: ROUTER.toLowerCase() }) },
    })
  );
  expect(comparisonStore.activeQuote?.execution?.approval?.spender).toBe(ROUTER);
  expect(comparisonStore.activeQuote?.execution?.data).toBe("0x4321");
  expect(comparisonStore.approvalUpgrade?.quote).toEqual(better);
});
