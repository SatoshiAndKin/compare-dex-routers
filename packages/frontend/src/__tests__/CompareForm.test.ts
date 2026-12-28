import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE_TOKEN } from "../lib/native.js";
import CompareForm from "../lib/components/CompareForm.svelte";
import { balanceStore } from "../lib/stores/balanceStore.svelte.js";
import { formStore } from "../lib/stores/formStore.svelte.js";
import { comparisonStore } from "../lib/stores/comparisonStore.svelte.js";
import { walletStore } from "../lib/stores/walletStore.svelte.js";
import { configStore } from "../lib/stores/configStore.svelte.js";
import { transactionStore } from "../lib/stores/transactionStore.svelte.js";
import type { CompareParams } from "../lib/stores/comparisonStore.svelte.js";
import { FROM, TO, SENDER, makeComparison, deferred } from "./quote-fixture.js";
const get = vi.hoisted(() =>
  vi.fn<
    (
      path: string,
      options?: { params?: { query?: CompareParams } }
    ) => Promise<{ data: ReturnType<typeof makeComparison>; response: Response }>
  >()
);
vi.mock("../lib/api.js", () => ({ apiClient: { GET: get } }));
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  comparisonStore.invalidate();
  balanceStore.clear();
  balanceStore.clearCache();
  transactionStore.busy = false;
  walletStore.address = null;
  walletStore.provider = null;
  walletStore.chainId = null;
  formStore.chainId = 1;
  formStore.mode = "exactIn";
  formStore.slippageBps = 50;
  formStore.sellAmount = "100";
  formStore.isLoading = false;
  formStore.fromToken = { address: FROM, chainId: 1, decimals: 6, symbol: "USDC" };
  formStore.toToken = { address: TO, chainId: 1, decimals: 6, symbol: "USDT" };
  configStore.nativeAssets = {};
  get.mockReset().mockResolvedValue({ data: makeComparison(), response: new Response() });
});
afterEach(() => {
  cleanup();
  comparisonStore.invalidate();
  vi.useRealTimers();
});
async function tick(ms = 600) {
  flushSync();
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
}
function comparisons() {
  return get.mock.calls.filter(([path]) => path === "/quote");
}
describe("mounted comparison lifecycle", () => {
  it("refreshes approval costs on connection even with zero crvUSD", async () => {
    const crvUSD = "0xf939e0a03fb07f59a73314e73794be0e57ac1b4e";
    formStore.fromToken = { address: crvUSD, chainId: 1, decimals: 18, symbol: "crvUSD" };
    formStore.toToken = {
      address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      chainId: 1,
      decimals: 18,
      symbol: "WETH",
    };
    render(CompareForm);
    await tick();
    expect(comparisons()[0]?.[1]?.params?.query?.sender).toBeUndefined();
    walletStore.provider = {
      request: vi.fn(async ({ method }) => (method === "eth_chainId" ? "0x1" : "0x0")),
    };
    walletStore.chainId = 1;
    walletStore.address = SENDER;
    await tick();
    expect(comparisons()).toHaveLength(2);
    expect(comparisons()[1]?.[1]?.params?.query).toMatchObject({
      sender: SENDER,
      from: crvUSD,
      approvalOnly: true,
    });
  });
  it("lets the user set max slippage before the first quote", async () => {
    const view = render(CompareForm);
    const control = view.getByRole("button", { name: "Edit slippage, 0.50%" });
    expect(control).toHaveTextContent("0.50%");
    await fireEvent.click(control);
    await fireEvent.click(view.getByRole("button", { name: "0.1%" }));
    expect(control).toHaveTextContent("0.10%");
    expect(control).toHaveAccessibleName("Edit slippage, 0.10%");
    await tick();
    expect(comparisons()).toHaveLength(1);
    expect(comparisons()[0]?.[1]?.params?.query).toMatchObject({ slippageBps: 10 });
  });
  it.each([
    "slippage",
    "chain",
    "account",
    "wallet chain",
    "wallet provider",
    "from",
    "to",
    "amount",
    "mode",
  ])("invalidates and requotes when %s changes", async (change) => {
    render(CompareForm);
    await tick();
    expect(comparisonStore.quotes).toHaveLength(2);
    comparisonStore.workflowProvider = "curve";
    if (change === "slippage") formStore.slippageBps = 100;
    if (change === "chain") formStore.chainId = 8453;
    if (change === "account") walletStore.address = SENDER;
    if (change === "wallet chain") walletStore.chainId = 8453;
    if (change === "wallet provider") walletStore.provider = { request: vi.fn() };
    if (change === "from") formStore.fromToken!.address = SENDER;
    if (change === "to") formStore.toToken!.address = SENDER;
    if (change === "amount") formStore.sellAmount = "200";
    if (change === "mode") {
      formStore.receiveAmount = "100";
      formStore.mode = "exactOut";
    }
    flushSync();
    expect(comparisonStore.workflowProvider).toBeNull();
    if (change === "account") expect(comparisonStore.activeQuote).toBeNull();
    else expect(comparisonStore.activeQuote?.provider).toBe("curve");
    expect(comparisonStore.quotes).toEqual(makeComparison().quotes);
    expect(comparisonStore.isCurrent(comparisonStore.quotes[0]!)).toBe(false);
    expect(comparisonStore.isLoading).toBe(true);
    await tick();
    expect(comparisons()).toHaveLength(2);
    const query = comparisons()[1]?.[1]?.params?.query;
    expect(query).toMatchObject({
      chainId: change === "chain" ? 8453 : 1,
      slippageBps: change === "slippage" ? 100 : 50,
      sender: undefined,
    });
    await tick(60_000);
    expect(comparisons()).toHaveLength(2);
  });
  it("retains the selected quote through amount edits, a slow response, and failure", async () => {
    render(CompareForm);
    await tick();
    comparisonStore.selectedProvider = "curve";
    const previous = comparisonStore.activeQuote!;
    const pending = deferred<Awaited<ReturnType<typeof get>>>();
    get.mockReturnValueOnce(pending.promise);
    formStore.sellAmount = "200";
    flushSync();
    expect(comparisonStore.activeQuote).toBe(previous);
    expect(comparisonStore.isCurrent(previous)).toBe(false);
    await tick();
    expect(comparisonStore.activeQuote).toBe(previous);
    expect(comparisonStore.isLoading).toBe(true);
    pending.reject(new Error("network unavailable"));
    await tick(0);
    expect(comparisonStore.activeQuote).toBe(previous);
    expect(comparisonStore.error).toBe("network unavailable");
    expect(comparisonStore.isCurrent(previous)).toBe(false);
    expect(comparisonStore.isLoading).toBe(false);
    formStore.sellAmount = "";
    flushSync();
    expect(comparisonStore.activeQuote).toBe(previous);
    expect(comparisonStore.isCurrent(previous)).toBe(false);
    expect(comparisonStore.isLoading).toBe(false);
    await tick();
    expect(comparisons()).toHaveLength(2);
    formStore.sellAmount = "100";
    await tick();
    expect(comparisonStore.activeQuote?.provider).toBe("0x");
    expect(comparisonStore.isCurrent(comparisonStore.activeQuote!)).toBe(true);
  });
  it("waits for selected metadata before sending the amount", async () => {
    formStore.fromToken!.decimals = null;
    render(CompareForm);
    await tick();
    expect(comparisons()).toHaveLength(0);
    formStore.fromToken!.decimals = 0;
    await tick();
    expect(comparisons()).toHaveLength(1);
  });
  it("loads changed trade inputs after a wallet action ends", async () => {
    render(CompareForm);
    await tick();
    transactionStore.busy = true;
    flushSync();
    formStore.slippageBps = 100;
    await tick();
    expect(comparisons()).toHaveLength(1);
    transactionStore.busy = false;
    await tick(0);
    expect(comparisons()).toHaveLength(2);
    expect(comparisons()[1]?.[1]?.params?.query).toMatchObject({ slippageBps: 100 });
  });
});

it("keeps the quote until a manual refresh after wallet balance changes", async () => {
  let raw = 99999999n;
  const provider = {
    request: vi.fn(async ({ method }: { method: string }) =>
      method === "eth_chainId" ? "0x1" : `0x${raw.toString(16)}`
    ),
  };
  walletStore.address = SENDER;
  walletStore.chainId = 1;
  walletStore.provider = provider;
  const refresh = async () => {
    balanceStore.clearCache();
    await balanceStore.fetchBalances(
      walletStore.provider!,
      SENDER,
      1,
      { address: FROM, decimals: 6 },
      null
    );
  };
  await refresh();
  const view = render(CompareForm);
  await tick();
  expect(comparisons()).toHaveLength(1);
  expect(comparisons()[0]?.[1]?.params?.query).toMatchObject({
    sender: SENDER,
    approvalOnly: true,
  });
  raw = 100000000n;
  await refresh();
  await tick(60_000);
  expect(comparisons()).toHaveLength(1);
  await fireEvent.click(view.getByRole("button", { name: "Compare Quotes" }));
  await tick(0);
  expect(comparisons()).toHaveLength(2);
  expect(comparisons()[1]?.[1]?.params?.query?.sender).toBe(SENDER);
});

it("waits for a manual balance refresh before sending a previously funded account", async () => {
  const next = deferred<unknown>();
  let refresh = false;
  walletStore.address = SENDER;
  walletStore.chainId = 1;
  walletStore.provider = {
    request: vi.fn(async ({ method }: { method: string }) =>
      method === "eth_chainId" ? "0x1" : refresh ? next.promise : "0x5f5e100"
    ),
  };
  await balanceStore.fetchBalances(
    walletStore.provider,
    SENDER,
    1,
    { address: FROM, decimals: 6 },
    null
  );
  const view = render(CompareForm);
  await tick();
  expect(comparisons()[0]?.[1]?.params?.query?.sender).toBe(SENDER);
  refresh = true;
  await fireEvent.submit(view.container.querySelector("form")!);
  await tick(0);
  expect(comparisonStore.isLoading).toBe(true);
  expect(comparisons()).toHaveLength(1);
  next.resolve("0x0");
  await tick(0);
  expect(comparisons()).toHaveLength(2);
  expect(comparisons()[1]?.[1]?.params?.query).toMatchObject({
    sender: SENDER,
    approvalOnly: true,
  });
});

describe("direct native conversion", () => {
  const wrappers = [
    [1, "ETH", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"],
    [10, "ETH", "0x4200000000000000000000000000000000000006"],
    [56, "BNB", "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"],
    [137, "POL", "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270"],
    [8453, "ETH", "0x4200000000000000000000000000000000000006"],
    [42161, "ETH", "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"],
    [43114, "AVAX", "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7"],
  ] as const;
  const amount = 1250000000000000000n;
  const hash = `0x${"a".repeat(64)}`;

  function configure(chainId: number, symbol: string, wrapped: string, unwrap: boolean) {
    const native = { chainId, address: NATIVE_TOKEN, decimals: 18, symbol, name: symbol };
    const wrappedToken = { ...native, address: wrapped, symbol: `W${symbol}` };
    configStore.nativeAssets = { [chainId]: { ...native, wrapped } };
    formStore.chainId = chainId;
    formStore.fromToken = unwrap ? wrappedToken : native;
    formStore.toToken = unwrap ? native : wrappedToken;
    formStore.mode = unwrap ? "exactOut" : "exactIn";
    formStore.sellAmount = unwrap ? "" : "1.25";
    formStore.receiveAmount = unwrap ? "1.25" : "";
    walletStore.address = SENDER;
    walletStore.chainId = chainId;
    const request = vi.fn(
      async ({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> => {
        switch (method) {
          case "eth_chainId":
            return `0x${chainId.toString(16)}`;
          case "eth_accounts":
            return [SENDER];
          case "eth_getCode":
            return "0x6000";
          case "eth_getBalance":
            return "0x4563918244f40000";
          case "eth_estimateGas":
            return "0xaaaa";
          case "eth_gasPrice":
          case "eth_getTransactionCount":
            return "0x1";
          case "eth_call":
            return (params?.[0] as { to: string }).to.toLowerCase() ===
              "0x420000000000000000000000000000000000000f"
              ? "0x10"
              : "0x4563918244f40000";
          case "eth_sendTransaction":
            return hash;
          case "eth_getTransactionReceipt":
            return { status: "0x1" };
          default:
            throw new Error(`Unexpected wallet method ${method}`);
        }
      }
    );
    walletStore.provider = { request };
    return request;
  }

  it.each(wrappers)(
    "wraps and unwraps on chain %s without requesting a quote",
    async (chainId, symbol, wrapped) => {
      for (const unwrap of [false, true]) {
        const request = configure(chainId, symbol, wrapped, unwrap);
        const view = render(CompareForm);
        await tick(18000);
        const inputName = unwrap ? `YOU RECEIVE ${symbol}` : `YOU SEND ${symbol}`;
        expect((view.getByLabelText(inputName) as HTMLInputElement).value).toBe("1.25");
        const action = unwrap ? "Unwrap" : "Wrap";
        await fireEvent.click(
          view.getByRole("button", { name: `${action} ${unwrap ? "W" : ""}${symbol}` })
        );
        await tick(0);
        expect(walletStore.message).toBe(`${action} confirmed`);
        expect(
          request.mock.calls.filter(([call]) => call.method === "eth_sendTransaction")
        ).toEqual([
          [
            {
              method: "eth_sendTransaction",
              params: [
                expect.objectContaining({
                  from: SENDER,
                  to: wrapped,
                  chainId: `0x${chainId.toString(16)}`,
                  value: unwrap ? "0x0" : `0x${amount.toString(16)}`,
                  data: unwrap
                    ? `0x2e1a7d4d${amount.toString(16).padStart(64, "0")}`
                    : "0xd0e30db0",
                }),
              ],
            },
          ],
        ]);
        expect(comparisons()).toEqual([]);
        view.unmount();
      }
    }
  );

  it("rejects a fractional base unit and stops before signing if the wallet network changes", async () => {
    const request = configure(...wrappers[0], false);
    formStore.sellAmount = "0.0000000000000000001";
    const view = render(CompareForm);
    const button = view.getByRole("button", { name: "Wrap ETH" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    formStore.sellAmount = "1.25";
    const original = request.getMockImplementation()!;
    let reads = 0;
    request.mockImplementation((call) =>
      call.method === "eth_chainId" && ++reads > 1 ? Promise.resolve("0x38") : original(call)
    );
    await tick();
    await fireEvent.click(button);
    await tick(0);
    expect(walletStore.message).toMatch(/Wallet network changed/);
    expect(request.mock.calls.some(([call]) => call.method === "eth_sendTransaction")).toBe(false);
    expect(comparisons()).toEqual([]);
  });
});
