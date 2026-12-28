import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comparisonStore as store } from "../lib/stores/comparisonStore.svelte.js";
import { preferencesStore } from "../lib/stores/preferencesStore.svelte.js";
import { deferred, FROM, TO, SENDER, makeComparison, makeQuote } from "./quote-fixture.js";
type TestResponse = { data: ReturnType<typeof makeComparison>; response: Response };
const { get } = vi.hoisted(() => ({ get: vi.fn<(...args: unknown[]) => Promise<TestResponse>>() }));
vi.mock("../lib/api.js", () => ({ apiClient: { GET: get } }));
const params = {
  chainId: 1,
  from: FROM,
  to: TO,
  amount: "100",
  slippageBps: 50,
  mode: "exactIn" as const,
};
beforeEach(() => {
  localStorage.clear();
  store.invalidate();
  get.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("one comparison response", () => {
  it("keeps a matching quote current as its displayed age increases", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    get.mockResolvedValue({ data: makeComparison(), response: new Response() });
    await store.compare(params);
    const quote = store.quotes[0]!;
    vi.setSystemTime(121_000);
    expect(store.isCurrent(quote)).toBe(true);
    expect(store.quoteRequestedAt(quote)).toBe(1_000);
    expect(get).toHaveBeenCalledTimes(1);
    store.invalidate();
    expect(store.isCurrent(quote)).toBe(false);
  });
  it("follows a new recommendation after a temporary Curve selection", async () => {
    get.mockResolvedValue({
      data: makeComparison({ recommendation: "curve" }),
      response: new Response(),
    });
    await store.compare(params);
    store.selectedProvider = "curve";
    get.mockResolvedValue({ data: makeComparison(), response: new Response() });
    await store.compare(params);
    expect(store.activeQuote?.provider).toBe("0x");
    expect(store.selectedProvider).toBeNull();
  });
  it("keeps the costs of a watched simulation without providing an executable route", async () => {
    const data = makeComparison();
    get.mockResolvedValueOnce({ data, response: new Response() });
    await store.compareWatched(params, SENDER);

    expect(get).toHaveBeenCalledExactlyOnceWith("/quote", {
      params: { query: { ...params, sender: SENDER } },
      signal: expect.any(AbortSignal),
    });
    expect(store.params?.sender).toBeUndefined();
    expect(store.activeQuote).toMatchObject({
      sender: null,
      execution: null,
      simulation_status: "succeeded",
      gas_cost_native: data.quotes[0]?.gas_cost_native,
    });
  });
  it("records the start of a single-provider refresh for only that quote", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    get.mockResolvedValueOnce({ data: makeComparison(), response: new Response() });
    await store.compare({ ...params, sender: SENDER });

    const reply = deferred<TestResponse>();
    get.mockReturnValueOnce(reply.promise);
    vi.setSystemTime(5_000);
    const refreshing = store.refreshProvider(store.quotes[0]!);
    vi.setSystemTime(12_000);
    reply.resolve({ data: makeComparison(), response: new Response() });
    expect(store.quoteRequestedAt(await refreshing)).toBe(5_000);
    expect(store.quoteRequestedAt(store.quotes[1]!)).toBe(1_000);
  });
  it("uses the server recommendation even when Curve has higher raw output", async () => {
    const data = makeComparison();
    get.mockResolvedValue({ data, response: new Response() });
    await store.compare(params);
    expect(get).toHaveBeenCalledExactlyOnceWith("/quote", {
      params: { query: params },
      signal: expect.any(AbortSignal),
    });
    expect(store.quotes[0]?.output_amount).toBe("99.95");
    expect(store.quotes[1]?.output_amount).toBe("99.98");
    expect(store.recommendation).toBe("0x");
    expect(store.recommendationReason).toBe(data.recommendation_reason);
    expect(store.recommendationBasis).toBe("gas_adjusted");
  });
  it.each(["exactIn", "exactOut"] as const)(
    "preserves server order and recommendation for %s",
    async (mode) => {
      const data = makeComparison({
        mode,
        recommendation: "curve",
        recommendation_basis: "raw_amount",
      });
      get.mockResolvedValue({ data, response: new Response() });
      await store.compare({ ...params, mode });
      expect(store.quotes).toEqual(data.quotes);
      expect(store.activeQuote?.provider).toBe("curve");
      expect(store.mode).toBe(mode);
      expect(store.recommendationBasis).toBe("raw_amount");
    }
  );
  it("drops flagged routes and keeps the first eligible result in server order", async () => {
    const data = makeComparison({
      recommendation: "nordstern",
      quotes: [
        makeQuote({ provider: "nordstern" }),
        makeQuote({ provider: "velora" }),
        makeQuote({ provider: "curve" }),
        makeQuote({ provider: "relay", output_amount_raw: "99999999" }),
      ],
    });
    get.mockResolvedValue({ data, response: new Response() });
    await store.compare({ ...params, sender: SENDER });
    const previous = store.activeQuote;
    if (!previous) throw new Error("Expected the original recommendation");

    expect(preferencesStore.setSkipPositiveSlippage(true)).toBe(true);
    expect(store.isCurrent(previous)).toBe(false);
    await store.compare({ ...params, sender: SENDER });
    expect(store.quotes.map((quote) => quote.provider)).toEqual(["curve", "relay"]);
    expect(store.recommendation).toBe("curve");
    expect(store.recommendationBasis).toBe("gas_adjusted");
    expect(get.mock.lastCall?.[1]).toMatchObject({
      params: { query: { ...params, sender: SENDER } },
    });
  });

  it("does not recommend a wallet preview after excluding its verified route", async () => {
    preferencesStore.setSkipPositiveSlippage(true);
    const data = makeComparison({
      recommendation: "kyberswap",
      quotes: [
        makeQuote({ provider: "kyberswap" }),
        makeQuote({ provider: "curve", simulation_status: "not_run", execution: null }),
      ],
    });
    get.mockResolvedValue({ data, response: new Response() });
    await store.compare({ ...params, sender: SENDER });
    expect(store.quotes.map((quote) => quote.provider)).toEqual(["curve"]);
    expect(store.activeQuote).toBeNull();
    expect(store.recommendationBasis).toBe("none");
    expect(store.recommendationReason).toMatch(/No verified route remains/);
  });

  it("reports when no quotes remain under the filter", async () => {
    preferencesStore.setSkipPositiveSlippage(true);
    const data = makeComparison({ quotes: [makeQuote({ provider: "0x" })] });
    get.mockResolvedValue({ data, response: new Response() });
    await store.compare(params);
    expect(store.quotes).toEqual([]);
    expect(store.recommendation).toBeNull();
    expect(store.recommendationReason).toMatch(/No quotes remain/);
    expect(store.hasResults).toBe(true);
  });

  it("keeps a manual selection on failure and replaces it only with the latest successful response", async () => {
    get.mockResolvedValue({ data: makeComparison(), response: new Response() });
    await store.compare(params);
    store.selectProvider("curve");
    const previous = store.activeQuote!;
    get.mockRejectedValueOnce(new Error("offline"));
    await store.compare(params);
    expect(store.activeQuote).toBe(previous);
    expect(store.isCurrent(previous)).toBe(false);
    const old = deferred<TestResponse>();
    const latest = deferred<TestResponse>();
    get.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    const first = store.compare(params);
    const second = store.compare(params);
    old.resolve({ data: makeComparison({ recommendation: "curve" }), response: new Response() });
    await first;
    expect(store.activeQuote).toBe(previous);
    expect(store.isLoading).toBe(true);
    latest.resolve({ data: makeComparison(), response: new Response() });
    await second;
    expect(store.activeQuote?.provider).toBe("0x");
    expect(store.isCurrent(store.activeQuote!)).toBe(true);
  });
  it("requires an explicit choice if the workflow provider disappears, even if it returns", async () => {
    store.workflowProvider = "curve";
    const data = makeComparison();
    get.mockResolvedValueOnce({
      data: { ...data, quotes: [data.quotes[0]!] },
      response: new Response(),
    });
    await store.compare(params);
    expect(store.activeProvider).toBe("curve");
    expect(store.activeQuote).toBeNull();
    get.mockResolvedValue({ data, response: new Response() });
    await store.compare(params);
    expect(store.activeQuote).toBeNull();
    store.selectProvider("0x");
    expect(store.activeQuote?.provider).toBe("0x");
    expect(store.workflowProvider).toBeNull();
  });
  it.each(["resolve", "reject"] as const)(
    "ignores an old request that finishes with %s while its replacement loads",
    async (finish) => {
      const old = deferred<Awaited<ReturnType<typeof get>>>();
      const latest = deferred<Awaited<ReturnType<typeof get>>>();
      get.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
      const first = store.compare(params);
      const second = store.compare({ ...params, slippageBps: 100 });
      if (finish === "resolve") old.resolve({ data: makeComparison(), response: new Response() });
      else old.reject(new Error("old request failed"));
      await first;
      expect(store.isLoading).toBe(true);
      expect(store.quotes).toEqual([]);
      expect(store.error).toBeNull();
      latest.resolve({
        data: makeComparison({ recommendation: "curve" }),
        response: new Response(),
      });
      await second;
      expect(store.isLoading).toBe(false);
      expect(store.recommendation).toBe("curve");
    }
  );
  it("keeps canceled results empty when transport ignores AbortSignal", async () => {
    const pending = deferred<Awaited<ReturnType<typeof get>>>();
    get.mockReturnValueOnce(pending.promise);
    const comparison = store.compare(params);
    store.invalidate();
    pending.resolve({ data: makeComparison(), response: new Response() });
    await comparison;
    expect(store.hasResults).toBe(false);
  });
  it("publishes one request error", async () => {
    get.mockRejectedValue(new Error("network unavailable"));
    await store.compare(params);
    expect(store.error).toBe("network unavailable");
    expect(store.isLoading).toBe(false);
  });
});

it("retains the previous USD snapshot until the latest complete response succeeds", async () => {
  const initial = makeComparison();
  get.mockResolvedValue({ data: initial, response: new Response() });
  await store.compare(params);
  const older = deferred<TestResponse>();
  get.mockReturnValueOnce(older.promise);
  const oldRequest = store.compare(params);
  expect(store.usdConversion).toEqual(initial.usd_conversion);
  expect(store.quotes[0]?.net_value_usd).toBe("995.2");
  expect(store.isCurrent(store.quotes[0]!)).toBe(false);
  const next = makeComparison({
    usd_conversion: null,
    quotes: initial.quotes.map((q) => ({ ...q, net_value_usd: null, gas_cost_usd: null })),
  });
  get.mockResolvedValueOnce({ data: next, response: new Response() });
  await store.compare(params);
  older.resolve({ data: initial, response: new Response() });
  await oldRequest;
  expect(store.usdConversion).toBeNull();
  expect(store.quotes[0]?.net_value_usd).toBeNull();
  get.mockRejectedValueOnce(new Error("offline"));
  await store.compare(params);
  expect(store.usdConversion).toBeNull();
  expect(store.quotes).toEqual(next.quotes);
  expect(store.isCurrent(store.quotes[0]!)).toBe(false);
});

describe("balance-aware comparisons", () => {
  const walletParams = { ...params, sender: "0x2222222222222222222222222222222222222222" };
  const preview = () => {
    const data = makeComparison({ recommendation: null, recommendation_basis: "none" });
    data.quotes = data.quotes.map((quote) => ({
      ...quote,
      sender: walletParams.sender,
      execution: null,
      simulation_status: "not_run" as const,
      gas_used: null,
      gas_cost_native: null,
      approval_gas_used: "50000",
      approval_gas_cost_native: "0.001",
    }));
    return data;
  };
  it.each([null, 0n, 99999999n, 100000000n, 100000001n])(
    "selects the simulation mode using raw input balance %s",
    async (raw) => {
      get.mockResolvedValue({
        data: raw !== null && raw >= 100000000n ? makeComparison() : preview(),
        response: new Response(),
      });
      await store.compare(walletParams, { read: () => raw, decimals: 6 });
      expect(get).toHaveBeenCalledTimes(1);
      expect(get.mock.calls[0]?.[1]).toMatchObject({
        params: {
          query: { sender: walletParams.sender },
        },
      });
      expect(
        (get.mock.calls[0]?.[1] as { params: { query: { approvalOnly?: boolean } } }).params.query
          .approvalOnly
      ).toBe(raw === null || raw < 100000000n ? true : undefined);
    }
  );
  it("checks approvals without simulating when the exact-output cap exceeds the balance", async () => {
    const data = preview();
    for (const quote of data.quotes) quote.max_input_amount_raw = "100500000";
    get.mockResolvedValue({ data, response: new Response() });
    await store.compare(
      { ...walletParams, mode: "exactOut" },
      { read: () => 100000000n, decimals: 6 }
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[1]).toMatchObject({
      params: { query: { sender: walletParams.sender, approvalOnly: true } },
    });
    expect(store.quotes.every((quote) => quote.execution === null)).toBe(true);
    expect(store.recommendation).toBeNull();
    expect(store.activeQuote?.approval_gas_cost_native).toBe("0.001");
  });
  it("publishes exact-output results together and preserves a preview when the wallet provider fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const first = preview();
    first.mode = "exactOut";
    first.quotes = first.quotes.map((quote) => ({ ...quote, mode: "exactOut" }));
    const next = makeComparison({ mode: "exactOut", quotes: [makeComparison().quotes[0]!] });
    next.failures = [
      {
        provider: "curve",
        stage: "quote",
        error: {
          name: "Error",
          message: "Wallet route unavailable",
          code: null,
          cause: null,
          details: null,
        },
      },
    ];
    const previewResponse = deferred<TestResponse>();
    const walletStarted = deferred<boolean>();
    const pending = deferred<TestResponse>();
    get.mockReturnValueOnce(previewResponse.promise).mockImplementationOnce(() => {
      walletStarted.resolve(true);
      return pending.promise;
    });
    const work = store.compare(
      { ...walletParams, mode: "exactOut" },
      { read: () => 100000000n, decimals: 6 }
    );
    vi.setSystemTime(2_000);
    previewResponse.resolve({ data: first, response: new Response() });
    await walletStarted.promise;
    expect(store.quotes).toEqual([]);
    expect(store.isLoading).toBe(true);
    expect(get.mock.calls[0]?.[1]).toMatchObject({
      params: { query: { sender: walletParams.sender, approvalOnly: true } },
    });
    expect(get.mock.calls[1]?.[1]).toMatchObject({
      params: { query: { sender: walletParams.sender } },
    });
    vi.setSystemTime(3_000);
    pending.resolve({ data: next, response: new Response() });
    await work;
    expect(store.quotes.map((quote) => store.quoteRequestedAt(quote))).toEqual([2_000, 1_000]);
    expect(store.quotes[1]).toMatchObject({
      provider: "curve",
      sender: walletParams.sender,
      execution: null,
      simulation_status: "not_run",
      approval_gas_used: "50000",
      approval_gas_cost_native: "0.001",
      trade_value_usd: null,
      gas_used: null,
    });
    expect(store.quotes[1]?.simulation_reason).toContain("Wallet route unavailable");
    expect(store.failures).toEqual([]);
    expect(store.recommendation).toBe("0x");
  });
  it("keeps previews when the wallet pass fails and never starts a third pass", async () => {
    get
      .mockResolvedValueOnce({ data: preview(), response: new Response() })
      .mockRejectedValueOnce(new Error("offline"));
    await store.compare(
      { ...walletParams, mode: "exactOut" },
      { read: () => 100000000n, decimals: 6 }
    );
    expect(get).toHaveBeenCalledTimes(2);
    expect(store.quotes).toHaveLength(2);
    expect(store.error).toBe("Wallet verification failed: offline");
    expect(store.isCurrent(store.quotes[0]!)).toBe(false);
  });
  it("ignores an obsolete wallet pass after an account change during approval checks", async () => {
    const pending = deferred<TestResponse>();
    get
      .mockResolvedValueOnce({ data: preview(), response: new Response() })
      .mockReturnValueOnce(pending.promise);
    const old = store.compare(
      { ...walletParams, mode: "exactOut" },
      { read: () => 100000000n, decimals: 6 }
    );
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    const replacement = preview();
    replacement.simulation_account = FROM;
    for (const quote of replacement.quotes) quote.sender = FROM;
    get.mockResolvedValueOnce({ data: replacement, response: new Response() });
    await store.compare({ ...walletParams, sender: FROM }, { read: () => 0n, decimals: 6 });
    pending.resolve({ data: makeComparison(), response: new Response() });
    await old;
    expect(store.quotes.every((quote) => quote.sender === FROM)).toBe(true);
  });
});
