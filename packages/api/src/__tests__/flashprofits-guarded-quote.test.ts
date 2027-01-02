import type { PublicClient } from "viem";
import { flashprofitsRouteSetups, flashprofitsWallet } from "../flashprofits-wallet.js";
import { simulateWalletTrade } from "../wallet-simulation.js";
import { afterEach, expect, it, vi } from "vitest";
import { fetchFlashprofitsPrices } from "../flashprofits.js";

vi.mock("../flashprofits-wallet.js", async (load) => {
  const actual = await load<typeof import("../flashprofits-wallet.js")>();
  return {
    ...actual,
    flashprofitsWallet: vi.fn(),
    flashprofitsRouteSetups: vi.fn(actual.flashprofitsRouteSetups),
  };
});
vi.mock("../wallet-simulation.js", () => ({ simulateWalletTrade: vi.fn() }));

vi.mocked(flashprofitsRouteSetups).mockResolvedValue([]);

const guardedPlan = `0x04${"00".repeat(68)}67`;

const input = "0x1111111111111111111111111111111111111111";
const output = "0x2222222222222222222222222222222222222222";
const request = {
  mode: "targetOut",
  chainId: 1,
  inputToken: input,
  outputToken: output,
  outputAmount: 101n,
  slippageBps: 50,
  swapperAccount: "0x3333333333333333333333333333333333333333",
} as const;
const unavailable = { status: "unavailable", reason: "Not requested" };

function mockQuote(overrides: Record<string, unknown> = {}) {
  const quoted = {
    status: "quoted",
    route: {
      nodes: [{ token: input }, { token: output }],
      legs: [{ inputToken: input, outputToken: output, inputAmount: "200", source: "market" }],
      inputAmount: "200",
      outputAmount: "101",
      maxInputAmount: "201",
      deadlineBlock: 103,
      ...overrides,
    },
  };
  const fetch = vi.fn<(url: URL) => Promise<Response>>(async () =>
    Response.json({
      blockNumber: 100,
      blockHash: `0x${"ab".repeat(32)}`,
      routers: [
        { id: "amount-flow-highs", name: "Flashprofits HiGHS" },
        { id: "single-hop-direct", name: "Flashprofits Direct" },
      ],
      "amount-flow-highs": quoted,
      "single-hop-direct": unavailable,
    })
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.mocked(flashprofitsRouteSetups).mockResolvedValue([]);
});

it("uses the common wallet quote endpoint for exact output", async () => {
  const fetch = mockQuote();
  const [result] = await fetchFlashprofitsPrices("https://flashprofits.example", request);
  expect(result).toMatchObject({
    success: true,
    provider: "Flashprofits HiGHS",
    inputAmount: 200n,
    outputAmount: 101n,
    maxInputAmount: 201n,
  });
  expect(fetch).toHaveBeenCalledWith(
    new URL(
      `https://flashprofits.example/api/v3/swap-quote?inputToken=${input}&outputToken=${output}&outputAmount=101&slippageBps=50`
    ),
    expect.any(Object)
  );
  expect(result).not.toHaveProperty("walletExecution");
});

it.each([{ outputAmount: "102" }, { maxInputAmount: "202" }, { deadlineBlock: undefined }])(
  "rejects an inconsistent exact output plan quote %j",
  async (overrides) => {
    mockQuote(overrides);
    const [result] = await fetchFlashprofitsPrices("https://flashprofits.example", request);
    expect(result).toMatchObject({ success: false, provider: "Flashprofits HiGHS" });
  }
);

const venue = "0x4444444444444444444444444444444444444444";
const proxy = "0x5555555555555555555555555555555555555555";
const oldHead = `0x${"ab".repeat(32)}`;
const routeId = `0x${"01".repeat(32)}`;
const simulation = {
  effects: "0xaa",
  gas: 150_000n,
  gasPrice: 1n,
  gasUsed: 100_000n,
  approvalGasUsed: 0n,
  setupGasUsed: 0n,
  approvalReset: false,
  sent: 200n,
  received: 102n,
} as const;

function directClient() {
  return {
    getCode: vi.fn(async () => "0x01"),
    getBlock: vi.fn(async () => ({ timestamp: 1000n })),
    readContract: vi.fn(),
  };
}

it("simulates the official venue transaction without waiting for a proxy", async () => {
  vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
  const fetch = mockQuote({
    walletExecution: {
      kind: "direct",
      wallet: request.swapperAccount,
      deadlineTimestamp: 1036,
      transaction: {
        to: venue,
        value: "0",
        data: "0x01234567",
        approval: { token: input, spender: venue },
      },
    },
  });
  const client = directClient();
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    client as unknown as PublicClient
  );
  expect(result).toMatchObject({
    walletExecution: { to: venue, data: "0x01234567", approval: { token: input, spender: venue } },
    walletSimulation: { outputAmount: 102n },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetch.mock.calls[0]?.[0]));
  expect(url.searchParams.get("walletOwner")).toBe(request.swapperAccount);
  expect(url.searchParams.has("executionAccount")).toBe(false);
  expect(flashprofitsWallet).toHaveBeenCalledTimes(1);
  expect(simulateWalletTrade).toHaveBeenCalledWith(
    expect.objectContaining({
      inputAmount: 201n,
      venueDirect: true,
      allowIntermediateRefunds: false,
      setup: [],
    })
  );
});

it("does not simulate a venue transaction that belongs to another wallet", async () => {
  mockQuote({
    walletExecution: {
      kind: "direct",
      wallet: proxy,
      deadlineTimestamp: 1036,
      transaction: {
        to: venue,
        value: "0",
        data: "0x01234567",
        approval: { token: input, spender: venue },
      },
    },
  });
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    directClient() as unknown as PublicClient
  );
  expect(result).toMatchObject({ walletSimulationError: expect.any(Error) });
  expect(simulateWalletTrade).not.toHaveBeenCalled();
  expect(flashprofitsWallet).toHaveBeenCalledTimes(1);
});

it.each([
  { mode: "targetOut", mismatched: false },
  { mode: "exactIn", mismatched: false },
  { mode: "exactIn", mismatched: true },
] as const)(
  "binds the identified AmountFlow route and permits positive refunds for the matching interpreter ($mode, mismatched: $mismatched)",
  async ({ mode, mismatched }) => {
    mockQuote({
      walletExecution: { kind: "amountFlow", routeId },
      ...(mode === "exactIn" && { maxInputAmount: undefined, deadlineBlock: undefined }),
    });
    const initialFetch = globalThis.fetch;
    const fetch = vi.fn(async (value: URL) => {
      const url = new URL(value);
      expect(url.searchParams.get("reserveAtoms")).toBe("true");
      if (!url.searchParams.has("executeRoute")) return initialFetch(value);
      expect(url.searchParams.get("quoteBlockHash")).toBe(oldHead);
      expect(url.searchParams.get("executeRoute")).toBe(routeId);
      const first = await initialFetch(value);
      const response = await first.json();
      response["amount-flow-highs"].route.execution = {
        account: proxy,
        plan: `${guardedPlan}1107`,
        nativeExecutionCost: "0",
        approvals: [],
        requiredContracts: [mismatched ? output : venue],
      };
      response["amount-flow-highs"].route.deadlineBlock = 103;
      return Response.json(response);
    });
    vi.stubGlobal("fetch", fetch);
    vi.mocked(flashprofitsWallet).mockResolvedValue({
      kind: "executor",
      account: proxy,
      interpreter: venue,
      sharedContracts: [],
    });
    vi.mocked(flashprofitsRouteSetups).mockResolvedValue([]);
    vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
    const [result] = await fetchFlashprofitsPrices(
      "https://flashprofits.example",
      mode === "exactIn" ? { ...request, mode, inputAmount: 200n } : request,
      undefined,
      directClient() as unknown as PublicClient,
      undefined,
      undefined,
      undefined,
      undefined,
      true
    );
    if (mismatched) {
      expect(result).not.toHaveProperty("walletExecution");
      expect(simulateWalletTrade).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({ walletExecution: { to: proxy } });
    expect(result).toMatchObject({ walletExecution: { deadline_block: 103 } });
    expect(flashprofitsRouteSetups).toHaveBeenCalledWith(expect.anything(), [venue], []);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(flashprofitsWallet).toHaveBeenCalledTimes(1);
    expect(simulateWalletTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        venueDirect: false,
        allowIntermediateRefunds: true,
        reservationFlags: 7,
      })
    );
  }
);

it.each(["retiredHead", "stagedRouteUnavailable"])(
  "refreshes an unavailable staged route once and uses only the fresh plan (%s)",
  async (code) => {
    mockQuote({ walletExecution: { kind: "amountFlow", routeId } });
    const initial = globalThis.fetch;
    const fetch = vi.fn(async (url: URL) => {
      if (url.searchParams.has("executeRoute")) {
        expect(url.searchParams.get("quoteBlockHash")).toBe(oldHead);
        return Response.json({ code }, { status: code === "retiredHead" ? 503 : 409 });
      }
      const response = await initial(url);
      if (fetch.mock.calls.length === 1) return response;
      const fresh = await response.json();
      fresh.blockHash = `0x${"cd".repeat(32)}`;
      fresh["amount-flow-highs"].route.inputAmount = "202";
      fresh["amount-flow-highs"].route.maxInputAmount = "204";
      fresh["amount-flow-highs"].route.execution = {
        account: proxy,
        plan: guardedPlan,
        nativeExecutionCost: "0",
        approvals: [],
        requiredContracts: [venue],
      };
      return Response.json(fresh);
    });
    vi.stubGlobal("fetch", fetch);
    vi.mocked(flashprofitsWallet).mockResolvedValue({
      kind: "executor",
      account: proxy,
      interpreter: venue,
      sharedContracts: [],
    });
    vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
    const [result] = await fetchFlashprofitsPrices(
      "https://flashprofits.example",
      request,
      undefined,
      directClient() as unknown as PublicClient
    );
    expect(result).toMatchObject({ maxInputAmount: 204n, walletExecution: { to: proxy } });
    expect(simulateWalletTrade).toHaveBeenCalledWith(
      expect.objectContaining({ inputAmount: 204n })
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  }
);

it("binds and simulates alternatives from the refreshed staged quote", async () => {
  const freshHead = `0x${"cd".repeat(32)}`;
  const alternativeId = `0x${"02".repeat(32)}`;
  const execution = {
    account: proxy,
    plan: guardedPlan,
    nativeExecutionCost: "0",
    approvals: [],
    requiredContracts: [venue],
  };
  mockQuote({ walletExecution: { kind: "amountFlow", routeId } });
  const initial = globalThis.fetch;
  let refreshed = false;
  const fetch = vi.fn(async (url: URL) => {
    const stagedHead = url.searchParams.get("quoteBlockHash");
    if (stagedHead === oldHead) {
      refreshed = true;
      return Response.json({ code: "retiredHead" }, { status: 503 });
    }
    const response = await initial(url);
    if (!refreshed) return response;
    const fresh = await response.json();
    fresh.blockNumber = 101;
    fresh.blockHash = freshHead;
    const route = fresh["amount-flow-highs"].route;
    const alternative = {
      ...route,
      inputAmount: "202",
      maxInputAmount: "204",
      walletExecution: { kind: "amountFlow", routeId: alternativeId },
    };
    if (stagedHead) {
      expect(stagedHead).toBe(freshHead);
      const stagedRoute = url.searchParams.get("executeRoute");
      expect([routeId, alternativeId]).toContain(stagedRoute);
      fresh["amount-flow-highs"].route = {
        ...(stagedRoute === alternativeId ? alternative : route),
        execution,
      };
    } else {
      route.alternatives = [alternative];
    }
    return Response.json(fresh);
  });
  vi.stubGlobal("fetch", fetch);
  vi.mocked(flashprofitsWallet).mockResolvedValue({
    kind: "executor",
    account: proxy,
    interpreter: venue,
    sharedContracts: [],
  });
  vi.mocked(simulateWalletTrade).mockImplementation(async ({ inputAmount }) => {
    if (inputAmount === 201n) throw new Error("Primary route reverted");
    return simulation;
  });
  const results = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    directClient() as unknown as PublicClient,
    undefined,
    "Flashprofits HiGHS"
  );
  expect(results).toEqual([
    expect.objectContaining({ pricingBlockNumber: 101n, walletSimulationError: expect.any(Error) }),
    expect.objectContaining({
      pricingBlockNumber: 101n,
      maxInputAmount: 204n,
      walletSimulation: expect.objectContaining({ outputAmount: 102n }),
    }),
  ]);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it.each([
  [0n, 1100, "router"],
  [201n, 1020, "router"],
  [201n, 1100, undefined],
] as const)(
  "checks existing Permit2 router permission before offering a trade (%s)",
  async (allowance, expires, step) => {
    const router = "0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca";
    vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
    const permit2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
    mockQuote({
      walletExecution: {
        kind: "direct",
        wallet: request.swapperAccount,
        deadlineTimestamp: 1036,
        transaction: {
          to: router,
          data: "0x01234567",
          value: "0",
          approval: { token: input, spender: permit2 },
          permit2,
        },
      },
    });
    const client = directClient();
    client.readContract.mockResolvedValue([allowance, expires, 0]);
    const [result] = await fetchFlashprofitsPrices(
      "https://flashprofits.example",
      request,
      undefined,
      client as unknown as PublicClient
    );
    expect(client.readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: permit2,
        functionName: "allowance",
        args: [request.swapperAccount, input, router],
      })
    );
    if (!step) {
      expect(result).toMatchObject({
        walletExecution: { approval: { token: input, spender: permit2 } },
      });
    } else {
      expect(result).toMatchObject({
        wallet_setup: {
          to: permit2,
          contract: {
            kind: "permit2",
            step,
            token: input,
            spender: router,
            amount: "201",
            deadline: 1120,
          },
        },
        walletSimulation: { outputAmount: 102n },
      });
      expect(result).not.toHaveProperty("walletExecution");
      expect(simulateWalletTrade).toHaveBeenCalledWith(
        expect.objectContaining({ permit2Setup: { to: permit2, data: expect.any(String) } })
      );
    }
    expect(flashprofitsWallet).toHaveBeenCalledTimes(1);
  }
);

it("keeps a standard-approval alternative when the Permit2 swap reverts", async () => {
  const router = "0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca";
  const permit2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
  const direct = (to: string, spender: string) => ({
    kind: "direct",
    wallet: request.swapperAccount,
    deadlineTimestamp: 1036,
    transaction: {
      to,
      value: "0",
      data: "0x01234567",
      approval: { token: input, spender },
      ...(spender === permit2 && { permit2 }),
    },
  });
  mockQuote({
    walletExecution: direct(router, permit2),
    alternatives: [
      {
        inputAmount: "202",
        maxInputAmount: "204",
        outputAmount: "101",
        deadlineBlock: 103,
        nodes: [{ token: input }, { token: output }],
        legs: [
          { inputToken: input, outputToken: output, inputAmount: "202", source: "other pool" },
        ],
        walletExecution: direct(venue, venue),
      },
    ],
  });
  const client = directClient();
  client.readContract.mockResolvedValue([0n, 0, 0]);
  vi.mocked(simulateWalletTrade).mockImplementation(async ({ tx }) => {
    if (tx.to === router) throw new Error("Simulated Permit2 router approval failed");
    return simulation;
  });
  const results = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    client as unknown as PublicClient
  );
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        provider: "Flashprofits HiGHS",
        walletSimulationError: expect.any(Error),
      }),
      expect.objectContaining({
        provider: "Flashprofits HiGHS",
        maxInputAmount: 204n,
        walletExecution: expect.objectContaining({ to: venue }),
      }),
    ])
  );
});

it("rejects an approval refresh for a different proxy before offering a transaction", async () => {
  mockQuote({
    execution: {
      account: proxy,
      plan: guardedPlan,
      nativeExecutionCost: "0",
      approvals: [],
      requiredContracts: [venue],
    },
  });
  vi.mocked(flashprofitsWallet).mockResolvedValue({
    kind: "executor",
    account: proxy,
    interpreter: venue,
    sharedContracts: [],
  });
  vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    directClient() as unknown as PublicClient,
    undefined,
    undefined,
    output
  );
  expect(result).toMatchObject({ success: false });
  expect(result).not.toHaveProperty("walletExecution");
});

it("sends the execution account on the initial request when the wallet binding is ready", async () => {
  const fetch = mockQuote({
    execution: {
      account: proxy,
      plan: guardedPlan,
      nativeExecutionCost: "0",
      approvals: [],
      requiredContracts: [venue],
    },
  });
  vi.mocked(flashprofitsWallet).mockResolvedValue({
    kind: "executor",
    account: proxy,
    interpreter: venue,
    sharedContracts: [],
  });
  vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    directClient() as unknown as PublicClient
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get("executionAccount")).toBe(
    proxy
  );
  expect(result).toMatchObject({ walletExecution: { to: proxy } });
});

it.each([guardedPlan, "0x03"])(
  "binds an Aero split with standard wallet parameters and rejects a downgraded plan (%s)",
  async (plan) => {
    const exactInput = { ...request, mode: "exactIn", inputAmount: 200n } as const;
    const initial = mockQuote({
      maxInputAmount: undefined,
      legs: [
        { inputToken: input, outputToken: output, inputAmount: "80", source: "Aero" },
        { inputToken: input, outputToken: output, inputAmount: "120", source: "Uniswap" },
      ],
      walletExecution: { kind: "amountFlow", routeId },
    });
    const fetch = vi.fn(async (url: URL) => {
      const binding = url.searchParams.has("executeRoute")
        ? { executeRoute: routeId, quoteBlockHash: oldHead }
        : {};
      expect(Object.fromEntries(url.searchParams)).toEqual({
        inputToken: input,
        outputToken: output,
        inputAmount: "200",
        walletExecution: "true",
        walletOwner: request.swapperAccount,
        executionAccount: proxy,
        slippageBps: "50",
        ...binding,
      });
      const response = await initial(url);
      if (!url.searchParams.has("executeRoute")) return response;
      const bound = await response.json();
      delete bound["amount-flow-highs"].route.walletExecution;
      bound["amount-flow-highs"].route.execution = {
        account: proxy,
        plan,
        nativeExecutionCost: "0",
        approvals: [],
        requiredContracts: [venue],
      };
      return Response.json(bound);
    });
    vi.stubGlobal("fetch", fetch);
    vi.mocked(flashprofitsWallet).mockResolvedValue({
      kind: "executor",
      account: proxy,
      interpreter: venue,
      sharedContracts: [],
    });
    vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
    const [result] = await fetchFlashprofitsPrices(
      "https://flashprofits.example",
      exactInput,
      undefined,
      directClient() as unknown as PublicClient
    );
    expect(flashprofitsWallet).toHaveBeenCalledWith(
      expect.anything(),
      request.swapperAccount,
      "https://flashprofits.example",
      undefined
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ success: true });
    if (plan === guardedPlan) {
      expect(result).toMatchObject({ walletExecution: { to: proxy, deadline_block: 103 } });
      expect(simulateWalletTrade).toHaveBeenCalledOnce();
    } else {
      expect(result).not.toHaveProperty("walletExecution");
      expect(simulateWalletTrade).not.toHaveBeenCalled();
    }
  }
);

it("deploys the shared interpreter once when both wallet and route require it", async () => {
  const interpreter = {
    to: input,
    data: "0x01",
    contract: {
      kind: "shared",
      address: venue,
      label: "interpreter",
      code_hash: oldHead,
      deployer_code_hash: oldHead,
    },
  } as const;
  const helper = {
    ...interpreter,
    data: "0x02",
    contract: { ...interpreter.contract, address: output, label: "callback" },
  } as const;
  mockQuote({
    execution: {
      account: proxy,
      plan: guardedPlan,
      nativeExecutionCost: "0",
      approvals: [],
      requiredContracts: [venue, output],
    },
  });
  vi.mocked(flashprofitsWallet).mockResolvedValue({
    kind: "setup",
    action: interpreter,
    planned: {
      wallet: { kind: "executor", account: proxy, interpreter: venue, sharedContracts: [] },
      steps: [interpreter],
    },
  });
  vi.mocked(flashprofitsRouteSetups).mockResolvedValue([{ ...interpreter }, helper]);
  vi.mocked(simulateWalletTrade).mockResolvedValue(simulation);
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    directClient() as unknown as PublicClient
  );
  expect(result).toMatchObject({ wallet_setup: interpreter });
  expect(vi.mocked(simulateWalletTrade).mock.calls[0]?.[0].setup).toEqual([
    { to: input, data: interpreter.data },
    { to: input, data: helper.data },
  ]);
});
