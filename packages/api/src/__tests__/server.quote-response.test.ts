import http from "node:http";
import { encodeFunctionData, parseAbi, zeroAddress, zeroHash } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteResponseSchema } from "../quote-response.js";
import type { Quote, SimulatedQuote, SwapParams } from "@spandex/core";

const guardedPlan = `0x04${"00".repeat(68)}67`;

const mocks = vi.hoisted(() => ({
  quotes: vi.fn(),
  filterProviders: vi.fn(),
  preview: vi.fn(),
  rate: vi.fn(),
  simulate: vi.fn(),
  balance: vi.fn(),
  gas: vi.fn(),
  block: vi.fn(),
  usd: vi.fn(),
  allowance: vi.fn(),
  approvalGas: vi.fn(),
}));
vi.mock("@spandex/core", async (original) => ({
  ...(await original<typeof import("@spandex/core")>()),
  prepareQuotes: async (args: {
    config: { aggregators: Array<{ name: () => string }> };
    swap: SwapParams;
    mapFn: (quote: Quote) => Promise<unknown>;
  }) =>
    (
      (await (args.swap.mode === "exactIn" &&
      args.swap.swapperAccount === PREVIEW &&
      args.swap.outputToken === WETH
        ? mocks.rate(args)
        : mocks.quotes(args))) as Array<Quote | Promise<Quote>>
    )
      .filter(
        (quote) =>
          !mocks.filterProviders() ||
          quote instanceof Promise ||
          args.config.aggregators.some((provider) => provider.name() === quote.provider)
      )
      .map(async (pending) => args.mapFn(await pending)),
  simulateQuote: mocks.simulate,
}));
vi.mock("../usd-price.js", async (original) => ({
  ...(await original<typeof import("../usd-price.js")>()),
  getQuoteUsdPrices: mocks.usd,
}));
vi.mock("../config.js", async (original) => {
  const actual = await original<typeof import("../config.js")>();
  return {
    ...actual,
    getSpandexConfig: () => {
      const config = actual.getSpandexConfig();
      for (const provider of config.aggregators)
        provider.fetchQuote = (swap, options) => mocks.preview(provider.name(), swap, options);
      return config;
    },
    getTokenDecimals: async (_chain: number, token: string) =>
      token === FROM ? 6 : token === WBTC ? 8 : 18,
    getTokenSymbol: async () => "TOKEN",
    getClient: () => ({
      getGasPrice: mocks.gas,
      getBlockNumber: async () => 100n,
      getBlock: mocks.block,
      getCode: async () => "0x01",
      getBalance: mocks.balance,
      readContract: (args: { functionName: string }) =>
        args.functionName === "balanceOf" ? mocks.balance(args) : mocks.allowance(args),
      estimateGas: mocks.approvalGas,
    }),
  };
});
const PREVIEW = "0xEe7aE85f2Fe2239E27D9c1E23fFFe168D63b4055";
const FROM = "0x1111111111111111111111111111111111111111";
const TO = "0x2222222222222222222222222222222222222222";
const SENDER = "0x3333333333333333333333333333333333333333";
const ROUTER = "0x4444444444444444444444444444444444444444";
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
function quote(
  provider = "kyberswap",
  input = 1000000n,
  output = 10n ** 18n,
  gasUsed: bigint | null = 10000n
) {
  return {
    success: true,
    provider,
    inputAmount: input,
    outputAmount: output,
    simulation: { success: true, outputAmount: output, gasUsed: gasUsed ?? undefined },
    txData: { to: ROUTER, data: "0xabcdef", value: 0n },
    approval: { token: FROM, spender: ROUTER },
  };
}
let server: http.Server;
let url: string;
async function call(query: Record<string, string | number> = {}, path = "/quote") {
  const params = new URLSearchParams(
    Object.entries({
      sender: SENDER,
      chainId: 1,
      from: FROM,
      to: WETH,
      amount: "1",
      slippageBps: 50,
      ...query,
    }).map(([key, value]) => [key, String(value)])
  );
  const response = await fetch(`${url}${path}?${params}`);
  return { response, body: await response.json() };
}
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.filterProviders.mockReturnValue(false);
  mocks.gas.mockResolvedValue(1000000000n);
  mocks.block.mockResolvedValue({ number: 100n, timestamp: 1000n });
  mocks.usd.mockResolvedValue({
    native: { price: 2000, timestamp: Math.floor(Date.now() / 1000) },
    input: null,
    output: null,
  });
  mocks.rate.mockResolvedValue([]);
  mocks.allowance.mockResolvedValue(0n);
  mocks.approvalGas.mockResolvedValue(50000n);
  mocks.quotes.mockResolvedValue([quote(), quote("curve")]);
  mocks.preview.mockImplementation(async (provider: string) =>
    ((await mocks.quotes()) as Quote[]).find((quote) => quote.provider === provider)
  );
  mocks.simulate.mockImplementation(async ({ quote }: { quote: SimulatedQuote }) => quote);
  mocks.balance.mockResolvedValue(10n ** 30n);
  const { handleRequest } = await import("../server.js");
  server = http.createServer(handleRequest);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  url = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const flashprofitsRouters = [
  { id: "amount-flow-highs", name: "Flashprofits HiGHS" },
  { id: "single-hop-direct", name: "Flashprofits Direct" },
];

const augustus = "0x6a000f20005980200259b80c5102003040001068";
function buy(output = 10n ** 18n, cap = 1_005_000n, input = 1_000_000n) {
  const data = encodeFunctionData({
    abi: parseAbi([
      "function swapExactAmountOutOnUniswapV3((address,address,uint256,uint256,uint256,bytes32,address,bytes),uint256,bytes) payable",
    ]),
    args: [[FROM, WETH, cap, output, input, zeroHash, zeroAddress, "0x1234"], 0n, "0x"],
  });
  return {
    ...quote("velora", input, output),
    details: { priceRoute: { blockNumber: 98 } },
    txData: { to: augustus, data, value: 0n },
    approval: { token: FROM, spender: augustus },
  };
}

const buyParams = { mode: "exactOut", provider: "velora" };
const buyResult = {
  effects: "0xab",
  gas: 600000n,
  gasPrice: 1000000000n,
  gasUsed: 110000n,
  approvalGasUsed: 41234n,
  approvalReset: true,
  setupGasUsed: 0n,
  sent: 999992n,
  received: 10n ** 18n,
} as const;

describe("Velora BUY through Spandex", () => {
  it("previews Exact Output without a Flashprofits quote or wallet transaction", async () => {
    vi.stubEnv("FLASHPROFITS_BASE_URL", "https://flashprofits.example");
    const original = globalThis.fetch;
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((url, options) =>
        String(url).startsWith("https://flashprofits.example")
          ? Promise.resolve(Response.json({ tokens: [] }))
          : original(url, options)
      );
    mocks.quotes.mockResolvedValue([buy()]);
    const { body } = await call({ ...buyParams, sender: "", to: WETH });
    expect(mocks.quotes).toHaveBeenCalledWith(
      expect.objectContaining({
        swap: expect.objectContaining({
          mode: "targetOut",
          outputAmount: 10n ** 18n,
          swapperAccount: PREVIEW,
        }),
      })
    );
    expect(
      mocks.quotes.mock.calls[0]?.[0].config.aggregators.map((a: { name: () => string }) =>
        a.name()
      )
    ).toEqual(["velora"]);
    expect(upstream.mock.calls.some(([url]) => String(url).includes("/api/v3/swap-quote"))).toBe(
      false
    );
    expect(body.quotes).toMatchObject([
      {
        provider: "velora",
        simulation_status: "not_run",
        execution: null,
        max_input_amount_raw: "1005000",
      },
    ]);
  });

  it("checks the Velora approval against the cap without simulating the swap", async () => {
    const simulation = await import("../wallet-simulation.js");
    const simulate = vi.spyOn(simulation, "simulateWalletTrade");
    mocks.quotes.mockResolvedValue([buy()]);
    mocks.allowance.mockResolvedValue(1000000n);
    const { body } = await call({ ...buyParams, approvalOnly: "true" });
    expect(simulate).not.toHaveBeenCalled();
    expect(body.quotes[0]).toMatchObject({
      approval_gas_used: "50000",
      execution: null,
      simulation_status: "not_run",
    });
    expect(mocks.approvalGas).toHaveBeenCalledWith(
      expect.objectContaining({
        data: `0x095ea7b3${augustus.slice(2).padStart(64, "0")}${1005000n.toString(16).padStart(64, "0")}`,
      })
    );
  });

  it("uses the simulated spend, exact approval cap and verified transaction", async () => {
    const simulation = await import("../wallet-simulation.js");
    const simulate = vi.spyOn(simulation, "simulateWalletTrade").mockResolvedValue(buyResult);
    mocks.quotes.mockResolvedValue([buy()]);
    const { body } = await call(buyParams);
    expect(simulate).toHaveBeenCalledWith(
      expect.objectContaining({
        inputAmount: 1005000n,
        venueDirect: true,
        swap: expect.objectContaining({ swapperAccount: SENDER, outputAmount: 10n ** 18n }),
      })
    );
    const result = QuoteResponseSchema.parse(body);
    expect(result.recommendation).toBe("velora");
    expect(result.quotes[0]).toMatchObject({
      input_amount_raw: "999992",
      max_input_amount_raw: "1005000",
      output_amount_raw: "1000000000000000000",
      approval_gas_used: "41234",
      simulation_status: "succeeded",
      execution: {
        to: augustus,
        approval: { token: FROM, spender: augustus },
        approval_reset: true,
        wallet_simulation: { effects: "0xab" },
      },
    });
  });

  it("accepts a generic native BUY only when its value funds the exact cap", async () => {
    const native = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
    const data = encodeFunctionData({
      abi: parseAbi([
        "function swapExactAmountOut(address,(address,address,uint256,uint256,uint256,bytes32,address),uint256,bytes,bytes) payable",
      ]),
      args: [
        ROUTER,
        [native, WETH, 1005000n, 10n ** 18n, 1000000n, zeroHash, SENDER],
        0n,
        "0x",
        "0x1234",
      ],
    });
    const simulation = await import("../wallet-simulation.js");
    const simulate = vi
      .spyOn(simulation, "simulateWalletTrade")
      .mockResolvedValue({ ...buyResult, approvalReset: false, approvalGasUsed: 0n });
    const candidate = (value: bigint) => ({
      ...buy(),
      approval: undefined,
      txData: { to: augustus, data, value },
    });
    mocks.quotes
      .mockResolvedValueOnce([candidate(1005000n)])
      .mockResolvedValueOnce([candidate(1005001n)]);
    const params = { ...buyParams, from: native };
    const { body } = await call(params);
    expect(body.quotes[0]).toMatchObject({
      approval_gas_used: "0",
      execution: { value: "1005000", approval: null, data },
    });
    expect((await call(params)).body.quotes).toEqual([]);
    expect(simulate).toHaveBeenCalledTimes(1);
  });

  it("reports a larger shortfall as a simulation failure without retrying", async () => {
    const simulation = await import("../wallet-simulation.js");
    vi.spyOn(simulation, "simulateWalletTrade").mockRejectedValue(
      new simulation.WalletOutputShortfall(2n)
    );
    mocks.quotes.mockResolvedValue([buy()]);
    const { body } = await call(buyParams);
    expect(mocks.quotes).toHaveBeenCalledTimes(1);
    expect(body.recommendation).toBeNull();
    expect(body.quotes).toEqual([]);
    expect(body.failures).toMatchObject([{ provider: "velora", stage: "simulation" }]);
  });

  it.each(["short", "overCap", "recovered"])(
    "limits a one-unit shortfall retry and preserves the original cap (%s)",
    async (outcome) => {
      const simulation = await import("../wallet-simulation.js");
      const short = new simulation.WalletOutputShortfall(1n);
      const simulate = vi.spyOn(simulation, "simulateWalletTrade").mockRejectedValueOnce(short);
      if (outcome === "short") simulate.mockRejectedValueOnce(short);
      else simulate.mockResolvedValueOnce(buyResult);
      const next =
        outcome === "overCap"
          ? buy(10n ** 18n + 1n, 1006500n, 1004000n)
          : buy(10n ** 18n + 1n, 1002500n);
      mocks.quotes.mockResolvedValueOnce([buy()]).mockResolvedValueOnce([next]);
      const { body } = await call(buyParams);
      expect(mocks.quotes).toHaveBeenCalledTimes(2);
      expect(mocks.quotes.mock.calls[1]?.[0].swap).toMatchObject({
        outputAmount: 10n ** 18n + 1n,
        slippageBps: 25,
      });
      expect(simulate).toHaveBeenCalledTimes(outcome === "overCap" ? 1 : 2);
      if (outcome === "recovered") {
        expect(body.recommendation).toBe("velora");
        expect(body.quotes[0]).toMatchObject({
          execution: { data: next.txData.data },
          max_input_amount_raw: "1002500",
          output_amount_raw: "1000000000000000000",
        });
      } else {
        expect(body.recommendation).toBeNull();
        expect(body.quotes).toEqual([]);
        expect(body.failures).toMatchObject([{ provider: "velora", stage: "simulation" }]);
      }
    }
  );

  it.each([
    buy(10n ** 18n, 1005001n),
    buy(10n ** 18n - 1n),
    { ...buy(), approval: { token: FROM, spender: ROUTER } },
    { ...buy(), txData: { ...buy().txData, to: ROUTER } },
  ])("rejects inconsistent Velora calldata or approvals", async (candidate) => {
    mocks.quotes.mockResolvedValue([candidate]);
    const { body } = await call(buyParams);
    expect(body.quotes).toEqual([]);
    expect(body.failures).toMatchObject([{ provider: "velora", stage: "quote" }]);
  });
});

describe("unified quote contract", () => {
  it("returns pricing and reference block timestamps for the same comparison", async () => {
    mocks.block.mockImplementation(async ({ blockNumber }: { blockNumber?: bigint }) =>
      blockNumber === 98n ? { number: 98n, timestamp: 976n } : { number: 100n, timestamp: 1000n }
    );
    mocks.quotes.mockResolvedValue([
      { ...quote("0x"), details: { blockNumber: "98" } },
      { ...quote("velora"), details: { priceRoute: { blockNumber: 98 } } },
      quote("relay"),
    ]);
    const { body } = await call({ sender: "", to: TO });
    const { quotes } = QuoteResponseSchema.parse(body);
    expect(quotes).toHaveLength(3);
    for (const result of quotes) {
      expect(result.quote_block).toEqual(
        result.provider === "relay"
          ? { number: "100", timestamp: 1000, source: "reference" }
          : { number: "98", timestamp: 976, source: "provider" }
      );
    }
    expect(mocks.block).toHaveBeenCalledTimes(2);
  });

  it("keeps prices available when the reference block lookup fails", async () => {
    mocks.block.mockRejectedValueOnce(new Error("RPC unavailable"));
    const { body } = await call({ sender: "", to: TO });
    const { quotes } = QuoteResponseSchema.parse(body);
    expect(quotes).toHaveLength(2);
    expect(quotes.every((quote) => quote.quote_block === undefined)).toBe(true);
  });

  it("starts the available route while a second provider is still quoting", async () => {
    const slow = Promise.withResolvers<ReturnType<typeof quote>>();
    mocks.quotes.mockResolvedValue([slow.promise, quote("nordstern")]);
    mocks.simulate.mockImplementation(async ({ quote: candidate }: { quote: SimulatedQuote }) => {
      if (candidate.provider === "nordstern") slow.resolve(quote("kyberswap"));
      return candidate;
    });
    const { body } = await call();
    expect(body.quotes.map((quote: Quote) => quote.provider)).toContain("nordstern");
    expect(mocks.simulate).toHaveBeenCalledTimes(2);
  });

  it("preserves wallet gas when an automatic access-list comparison is unavailable", async () => {
    const wallet = QuoteResponseSchema.parse((await call()).body);
    expect(wallet.quotes).toHaveLength(2);
    expect(wallet.quotes.every((quote) => quote.access_list_comparison === null)).toBe(true);
    expect(wallet.quotes.every((quote) => quote.gas_used === "10000")).toBe(true);
    const preview = QuoteResponseSchema.parse((await call({ sender: "" })).body);
    expect(preview.quotes.every((quote) => quote.access_list_comparison === undefined)).toBe(true);
  });

  it("recommends the route with the better verified after-gas fill and includes its access list", async () => {
    const helper = await import("../access-list-comparison.js");
    const entries = [{ address: ROUTER, storageKeys: [] }];
    mocks.quotes.mockResolvedValue([
      quote("kyberswap", 1000000n, 10n ** 18n + 1n),
      { ...quote("curve"), txData: { to: ROUTER, data: "0x1234", value: 0n } },
    ]);
    const capture = vi.spyOn(helper, "captureSwapSimulation").mockImplementation((client, tx) => ({
      client,
      compare: async () =>
        tx.data === "0x1234"
          ? {
              comparison: {
                block_number: "101",
                without_access_list_gas: "10000",
                with_access_list_gas: "9500",
                generated_access_list_gas: "9500",
                variant: "generated",
              },
              selected: { entries, gas_limit: "11400" },
            }
          : null,
    }));
    try {
      const wallet = QuoteResponseSchema.parse((await call()).body);
      expect(wallet.recommendation).toBe("curve");
      expect(wallet.quotes[0]?.gas_used).toBe("9500");
      expect(wallet.quotes[0]?.execution?.access_list).toEqual({ entries, gas_limit: "11400" });
      expect(wallet.quotes[1]?.execution?.access_list).toBeUndefined();
    } finally {
      capture.mockRestore();
    }
  });

  it("ranks simulated output and retains the original quote", async () => {
    mocks.quotes.mockResolvedValue([
      quote("kyberswap", 1000000n, 2n * 10n ** 18n),
      quote("nordstern"),
    ]);
    mocks.simulate.mockImplementation(async ({ quote }: { quote: SimulatedQuote }) =>
      quote.provider === "kyberswap"
        ? { ...quote, simulation: { success: true, outputAmount: 10n ** 17n, gasUsed: 10000n } }
        : quote
    );
    const { body } = await call();
    expect(body.recommendation).toBe("nordstern");
    expect(
      body.quotes.find((candidate: Quote) => candidate.provider === "kyberswap")
    ).toMatchObject({
      quoted_output_amount: "2",
      output_amount: "0.1",
    });
  });

  it("only simulates the requested provider when refreshing a route", async () => {
    mocks.quotes.mockResolvedValue([quote(), quote("nordstern")]);
    mocks.filterProviders.mockReturnValue(true);
    const { body } = await call({ provider: "kyberswap" });
    expect(body.quotes.map((quote: Quote) => quote.provider)).toEqual(["kyberswap"]);
    expect(mocks.simulate).toHaveBeenCalledTimes(1);
  });

  it("excludes blocked intermediate tokens before ranking and annotates opt-out routes", async () => {
    const address = "0xce3f08e664693ca792cace4af1364d5e220827b2";
    const extensions = {
      blockSource: "Flashprofits",
      blockReason: "Migrated token.",
      blockSourceUrl: "https://example.org/migration",
    };
    const source = "https://flashprofits.example/blocked-tokenlist.json";
    vi.stubEnv("FLASHPROFITS_TOKENLIST_URL", source);
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input) === source
        ? Promise.resolve(
            Response.json({
              name: "Flashprofits Blocked",
              timestamp: "2026-11-16T07:30:00Z",
              version: { major: 1, minor: 0, patch: 0 },
              tokens: [
                {
                  address,
                  chainId: 1,
                  name: "Saitama",
                  symbol: "SAITAMA",
                  decimals: 9,
                  extensions,
                },
              ],
            })
          )
        : originalFetch(input, init)
    );
    const hop = "0x" + address.slice(2).toUpperCase();
    mocks.quotes.mockResolvedValue([
      {
        ...quote("kyberswap", 1000000n, 2n * 10n ** 18n),
        route: {
          nodes: [{ address: FROM }, { address: WETH }],
          edges: [
            { source: FROM, target: hop, key: "first", value: 1 },
            { source: hop, target: WETH, key: "second", value: 1 },
          ],
        },
      },
      quote("curve"),
    ]);
    const strict = QuoteResponseSchema.parse((await call()).body);
    expect(strict.quotes.map((result) => result.provider)).toEqual(["curve"]);
    expect(strict.recommendation).toBe("curve");
    expect(strict.failures).toMatchObject([
      { provider: "kyberswap", error: { code: "TOKEN_BLOCKED" } },
    ]);

    const relaxed = QuoteResponseSchema.parse((await call({ tokenSafetyFilter: "false" })).body);
    expect(relaxed.recommendation).toBe("kyberswap");
    expect(relaxed.quotes[0]?.blocked_tokens).toEqual([{ chainId: 1, address, ...extensions }]);
    const endpoint = QuoteResponseSchema.parse(
      (await call({ from: address, tokenSafetyFilter: "false" })).body
    );
    expect(endpoint.quotes.every((result) => result.blocked_tokens?.[0]?.address === address)).toBe(
      true
    );
  });

  it.each([
    [undefined, undefined],
    [3, undefined],
    [5, undefined],
    [8, undefined],
    [3, "Flashprofits HiGHS"],
    [3, "Flashprofits Direct"],
    [3, "Future Routing"],
  ] as const)(
    "ranks Flashprofits preview with maxHops=%s and provider=%s",
    async (maxHops, provider) => {
      const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
      vi.stubEnv("FLASHPROFITS_BASE_URL", base);
      const remote = vi.fn((url: URL) => {
        expect(url.searchParams.toString()).toBe(
          `inputToken=${FROM}&outputToken=${TO}&inputAmount=1000000` +
            (maxHops === undefined ? "" : `&maxHops=${maxHops}`)
        );
        const quoted = (outputAmount: string, source: string) => ({
          status: "quoted",
          route: {
            inputAmount: "1000000",
            outputAmount,
            nodes: [{ token: FROM }, { token: TO }],
            legs: [{ inputToken: FROM, outputToken: TO, inputAmount: "1000000", source }],
          },
        });
        return Response.json({
          blockNumber: 100,
          routers: [...flashprofitsRouters, { id: "future-routing", name: "Future Routing" }],
          blockHash: `0x${"a".repeat(64)}`,
          "single-hop-direct": quoted("1100000000000000000", "direct pool"),
          "amount-flow-highs": quoted("1200000000000000000", "split pool"),
          "future-routing": quoted("1000000000000000000", "split pool"),
        });
      });
      const original = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
        String(input).startsWith(`${base}/api/v3/swap-quote?`)
          ? Promise.resolve(remote(new URL(String(input))))
          : original(input, init)
      );
      const { body } = await call({
        sender: "",
        to: TO,
        ...(provider === undefined ? {} : { provider }),
        ...(maxHops === undefined ? {} : { maxHops }),
      });
      const result = QuoteResponseSchema.parse(body);
      expect(remote).toHaveBeenCalledTimes(1);
      const { getMetrics } = await import("../metrics.js");
      expect(getMetrics()).toContain('flashprofits_upstream_requests_total{outcome="200"} 1\n');
      const names = result.quotes.map((quote) => quote.provider);
      if (provider) expect(names).toEqual([provider]);
      else {
        expect(names.slice(0, 2)).toEqual(["Flashprofits HiGHS", "Flashprofits Direct"]);
        expect(names).toContain("Future Routing");
      }
      expect(result.quotes[0]).toMatchObject({
        execution: null,
        route: {
          edges: [
            {
              source: FROM,
              target: TO,
              key: provider === "Flashprofits Direct" ? "direct pool" : "split pool",
            },
          ],
        },
      });
    }
  );

  it.each(["0", "9", "3.5", "3junk"])("rejects invalid maxHops=%s", async (maxHops) => {
    const { response } = await call({ maxHops });
    expect(response.status).toBe(400);
  });

  it("requests Flashprofits prices without an execution account when the wallet has no executor", async () => {
    const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
    vi.stubEnv("FLASHPROFITS_BASE_URL", base);
    const remote = vi.fn((url: URL) => {
      expect(url.searchParams.has("executionAccount")).toBe(false);
      const noRoute = { status: "unavailable", reason: "no route" };
      return Response.json({
        blockNumber: 100,
        routers: flashprofitsRouters,
        blockHash: `0x${"a".repeat(64)}`,
        "single-hop-direct": { status: "unavailable", reason: "No single-hop route" },
        "amount-flow-highs": noRoute,
      });
    });
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).startsWith(`${base}/api/v3/swap-quote?`)
        ? Promise.resolve(remote(new URL(String(input))))
        : original(input, init)
    );
    const { response, body } = await call({ sender: SENDER });
    expect(remote).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(QuoteResponseSchema.parse(body).failures).toMatchObject([
      { provider: "Flashprofits HiGHS", error: { message: "no route" } },
      { provider: "Flashprofits Direct", error: { message: "No single-hop route" } },
    ]);
  });

  it.each([false, true])(
    "ranks Exact Output by verified debit and retains the cap when the HiGHS simulation fails: %s",
    async (highsFails) => {
      const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
      vi.stubEnv("FLASHPROFITS_BASE_URL", base);
      const wallet = await import("../flashprofits-wallet.js");
      vi.spyOn(wallet, "flashprofitsWallet").mockResolvedValue({
        kind: "executor",
        account: ROUTER,
        interpreter: TO,
        sharedContracts: [],
      });
      const simulation = await import("../wallet-simulation.js");
      vi.spyOn(wallet, "flashprofitsRouteSetups").mockResolvedValue([]);
      vi.spyOn(simulation, "simulateWalletTrade").mockImplementation(async ({ inputAmount }) => {
        if (highsFails && inputAmount === 1_005_000n) throw new Error("HiGHS swap reverted");
        return {
          effects: "0x",
          gas: 60_000n,
          gasPrice: 1_000_000_000n,
          gasUsed: 50_000n,
          approvalGasUsed: 0n,
          approvalReset: false,
          setupGasUsed: 0n,
          sent: inputAmount === 1_005_000n ? 1_004_000n : 1_002_000n,
          received: 10n ** 18n,
        };
      });
      const blockHash = `0x${"a".repeat(64)}`;
      const routeId = `0x${"b".repeat(64)}`;
      const route = (inputAmount: string, maxInputAmount: string) => ({
        inputAmount,
        maxInputAmount,
        deadlineBlock: 103,
        outputAmount: "1000000000000000000",
        nodes: [{ token: FROM }, { token: WETH }],
        legs: [{ inputToken: FROM, outputToken: WETH, inputAmount, source: "pool" }],
      });
      const highs = {
        ...route("1000000", "1005000"),
        walletExecution: { kind: "amountFlow", routeId },
      };
      const direct = {
        ...route("1001000", "1006005"),
        walletExecution: {
          kind: "direct",
          wallet: SENDER,
          deadlineTimestamp: 1036,
          transaction: {
            to: ROUTER,
            data: "0x12345678",
            value: "0",
            approval: { token: FROM, spender: ROUTER },
          },
        },
      };
      const original = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = new URL(String(input));
        if (!String(url).startsWith(`${base}/api/v3/swap-quote?`)) return original(input, init);
        expect(url.searchParams.get("walletExecution")).toBe("true");
        expect(url.searchParams.get("walletOwner")).toBe(SENDER);
        const followUp = url.searchParams.has("executeRoute");
        if (followUp) {
          expect(url.searchParams.get("executeRoute")).toBe(routeId);
          expect(url.searchParams.get("quoteBlockHash")).toBe(blockHash);
        }
        return Promise.resolve(
          Response.json({
            blockNumber: 100,
            routers: flashprofitsRouters,
            blockHash,
            "amount-flow-highs": {
              status: "quoted",
              route: {
                ...highs,
                ...(followUp && {
                  execution: {
                    account: ROUTER,
                    plan: guardedPlan,
                    requiredContracts: [TO],
                    nativeExecutionCost: "0",
                    approvals: [],
                  },
                }),
              },
            },
            "single-hop-direct": { status: "quoted", route: direct },
          })
        );
      });
      const approval = await call({ mode: "exactOut", approvalOnly: "true" });
      expect(simulation.simulateWalletTrade).not.toHaveBeenCalled();
      expect(approval.body.quotes).toMatchObject([
        { provider: "Flashprofits HiGHS", approval_gas_used: "50000", execution: null },
        { provider: "Flashprofits Direct", approval_gas_used: "50000", execution: null },
      ]);
      const { body } = await call({ mode: "exactOut" });
      const result = QuoteResponseSchema.parse(body);
      expect(result.recommendation).toBe("Flashprofits Direct");
      expect(result.quotes[0]).toMatchObject({
        provider: "Flashprofits Direct",
        input_amount_raw: "1002000",
        max_input_amount_raw: "1006005",
      });
      if (highsFails) {
        expect(result.quotes.map(({ provider }) => provider)).toEqual(["Flashprofits Direct"]);
        expect(result.failures).toContainEqual(
          expect.objectContaining({ provider: "Flashprofits HiGHS", stage: "simulation" })
        );
      }
    }
  );

  it.each([220_000n, 0n])("excludes setup gas from ranking (%s units)", async (setupGasUsed) => {
    const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
    vi.stubEnv("FLASHPROFITS_BASE_URL", base);
    const wallet = await import("../flashprofits-wallet.js");
    const simulation = await import("../wallet-simulation.js");
    vi.spyOn(wallet, "flashprofitsRouteSetups").mockResolvedValue([]);
    const setup = {
      to: TO,
      data: "0x1234",
      contract: { kind: "executor" as const, address: ROUTER, code_hash: `0x${"a".repeat(64)}` },
    };
    vi.spyOn(wallet, "flashprofitsWallet").mockResolvedValue({
      kind: "setup",
      action: setup,
      planned: {
        wallet: { kind: "executor", account: ROUTER, interpreter: TO, sharedContracts: [] },
        steps: [setup],
      },
    });
    const simulate = vi.spyOn(simulation, "simulateWalletTrade").mockResolvedValue({
      effects: `0x${"a".repeat(64)}`,
      gas: 60_000n,
      gasPrice: 1_000_000_000n,
      gasUsed: 50_000n,
      approvalGasUsed: 45_000n,
      setupGasUsed,
      approvalReset: false,
      sent: 1_000_000n,
      received: 1_000_100_000_000_000_000n,
    });
    const remote = vi.fn((url: URL) => {
      const routeId = `0x${"b".repeat(64)}`;
      const followUp = url.searchParams.has("executeRoute");
      expect(url.searchParams.get("executionAccount")).toBe(ROUTER);
      expect(followUp).toBe(false);
      return Response.json({
        blockNumber: 100,
        routers: flashprofitsRouters,
        blockHash: `0x${"a".repeat(64)}`,
        "amount-flow-highs": {
          status: "quoted",
          route: {
            inputAmount: "1000000",
            outputAmount: "1000100000000000000",
            nodes: [{ token: FROM }, { token: WETH }],
            legs: [{ inputToken: FROM, outputToken: WETH, inputAmount: "1000000", source: "pool" }],
            walletExecution: { kind: "amountFlow", routeId },
            deadlineBlock: 103,
            execution: {
              account: ROUTER,
              plan: guardedPlan,
              nativeExecutionCost: "0",
              approvals: [],
              requiredContracts: [TO],
            },
          },
        },
        "single-hop-direct": { status: "unavailable", reason: "No route" },
      });
    });
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).startsWith(`${base}/api/v3/swap-quote?`)
        ? Promise.resolve(remote(new URL(String(input))))
        : original(input, init)
    );
    const { body } = await call();
    const result = QuoteResponseSchema.parse(body);
    expect(simulate).toHaveBeenCalledWith(
      expect.objectContaining({
        setup: [{ to: TO, data: "0x1234" }],
        tx: expect.objectContaining({ to: ROUTER }),
      })
    );
    expect(result).toMatchObject({
      recommendation: "Flashprofits HiGHS",
      recommendation_basis: "gas_adjusted",
    });
    expect(result.quotes.find(({ provider }) => provider === "Flashprofits HiGHS")).toMatchObject({
      execution: null,
      wallet_setup: setup,
      simulation_status: "succeeded",
      gas_used: "50000",
      approval_gas_used: "45000",
      setup_gas_used: setupGasUsed.toString(),
      setup_gas_cost_native: setupGasUsed === 0n ? "0" : "0.00022",
      gas_cost_native: "0.000095",
      net_value_native: "1.000005",
    });
  });

  it("estimates shared setup once and leaves the full trade cost unknown", async () => {
    const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
    vi.stubEnv("FLASHPROFITS_BASE_URL", base);
    const wallet = await import("../flashprofits-wallet.js");
    const setup = {
      to: ROUTER,
      data: "0x1234",
      contract: {
        kind: "shared" as const,
        address: TO,
        label: "shared wallet factory",
        code_hash: `0x${"a".repeat(64)}`,
        deployer_code_hash: `0x${"b".repeat(64)}`,
      },
    };
    vi.spyOn(wallet, "flashprofitsWallet").mockResolvedValue({ kind: "setup", action: setup });
    mocks.quotes.mockResolvedValue([]);
    const route = {
      status: "quoted",
      route: {
        walletExecution: { kind: "amountFlow", routeId: `0x${"b".repeat(64)}` },
        inputAmount: "1000000",
        outputAmount: "1000000000000000000",
        nodes: [{ token: FROM }, { token: WETH }],
        legs: [{ inputToken: FROM, outputToken: WETH, inputAmount: "1000000", source: "pool" }],
      },
    };
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).startsWith(`${base}/api/v3/swap-quote?`)
        ? Promise.resolve(
            Response.json({
              blockNumber: 100,
              routers: flashprofitsRouters,
              blockHash: `0x${"a".repeat(64)}`,
              "amount-flow-highs": route,
              "single-hop-direct": route,
            })
          )
        : original(input, init)
    );
    const { body } = await call();
    const result = QuoteResponseSchema.parse(body);
    expect(mocks.approvalGas).toHaveBeenCalledExactlyOnceWith({
      account: SENDER,
      to: ROUTER,
      data: "0x1234",
    });
    expect(result.recommendation).toBeNull();
    expect(result.recommendation_basis).toBe("none");
    expect(result.quotes).toHaveLength(2);
    for (const resultQuote of result.quotes)
      expect(resultQuote).toMatchObject({
        execution: null,
        gas_cost_native: null,
        setup_gas_used: "50000",
        setup_gas_cost_native: "0.00005",
      });
  });

  it("keeps other DEX results when the private Flashprofits endpoint is unavailable", async () => {
    const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
    vi.stubEnv("FLASHPROFITS_BASE_URL", base);
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).startsWith(`${base}/api/v3/swap-quote?`)
        ? Promise.resolve(new Response(null, { status: 503 }))
        : original(input, init)
    );
    const { body } = await call({ to: TO });
    const result = QuoteResponseSchema.parse(body);
    expect(result.quotes.map(({ provider }) => provider)).toContain("kyberswap");
    expect(result.failures.map(({ provider }) => provider)).toEqual(["Flashprofits"]);
    const { getMetrics } = await import("../metrics.js");
    expect(getMetrics()).toContain('flashprofits_upstream_requests_total{outcome="503"} 1\n');
  });

  it("counts an aborted Flashprofits fetch without inventing unavailable router names", async () => {
    const controller = new AbortController();
    const remote = vi.spyOn(globalThis, "fetch");
    remote.mockImplementation((_input, init) => {
      const signal = init?.signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const { fetchFlashprofitsPrices } = await import("../flashprofits.js");
    const { getMetrics } = await import("../metrics.js");
    const request = fetchFlashprofitsPrices(
      "http://flashprofits.flashprofits.svc.cluster.local:3000",
      {
        chainId: 1,
        inputToken: FROM,
        outputToken: TO,
        swapperAccount: PREVIEW,
        slippageBps: 50,
        mode: "exactIn",
        inputAmount: 1000000n,
      },
      controller.signal
    );
    controller.abort();
    expect(await request).toMatchObject([{ success: false, provider: "Flashprofits" }]);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(getMetrics()).toContain('flashprofits_upstream_requests_total{outcome="cancelled"} 1\n');
  });

  it("cancels the pending Flashprofits call when the quote client disconnects", async () => {
    const base = "http://flashprofits.flashprofits.svc.cluster.local:3000";
    vi.stubEnv("FLASHPROFITS_BASE_URL", base);
    const upstreamStarted = Promise.withResolvers<undefined>();
    const upstreamClosed = Promise.withResolvers<undefined>();
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (!String(input).startsWith(base)) return original(input, init);
      const signal = init?.signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => {
            upstreamClosed.resolve(undefined);
            reject(signal.reason);
          },
          { once: true }
        );
        upstreamStarted.resolve(undefined);
      });
    });

    const query = new URLSearchParams({
      chainId: "1",
      from: FROM,
      to: TO,
      amount: "1",
      slippageBps: "50",
    });
    const target = new URL("/quote", url);
    target.search = query.toString();
    const request = http.get(target);
    request.on("error", () => {});
    await upstreamStarted.promise;
    request.destroy();
    await upstreamClosed.promise;
  });

  it("uses the 0x indicative endpoint for wallet-free comparisons and ETH valuation", async () => {
    vi.stubEnv("ZEROX_API_KEY", "test-0x-price-key");
    vi.resetModules();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            liquidityAvailable: true,
            sellAmount: "1000000",
            buyAmount: "2000000000000000000",
            route: {
              tokens: [{ address: FROM, symbol: "TOKEN" }],
              fills: [{ from: FROM, to: TO, source: "Test pool", proportionBps: "10000" }],
            },
          })
        )
    );
    const { quoteRoutes } = await import("../quotes.js");
    const result = await quoteRoutes({
      chainId: 1,
      from: FROM,
      to: TO,
      amount: "1",
      slippageBps: 50,
      mode: "exactIn",
    });
    const urls = fetchMock.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map((url) => url.pathname)).toEqual(Array(2).fill("/swap/allowance-holder/price"));
    expect(urls.map((url) => url.searchParams.get("buyToken"))).toEqual([WETH, TO]);
    expect(
      urls.every((url) => !url.searchParams.has("taker") && !url.searchParams.has("recipient"))
    ).toBe(true);
    expect(
      mocks.quotes.mock.calls[0]?.[0].config.aggregators.map((provider: { name(): string }) =>
        provider.name()
      )
    ).not.toContain("0x");
    expect(QuoteResponseSchema.parse(result).quotes[0]).toMatchObject({
      provider: "0x",
      output_amount: "2",
      simulation_status: "not_run",
      execution: null,
      route: { edges: [{ key: "Test pool", value: 10000 }] },
    });
    expect(mocks.simulate).not.toHaveBeenCalled();

    // The reference price is now cached. Wallet routes go through Spandex.
    fetchMock.mockClear();
    await quoteRoutes({
      chainId: 1,
      from: FROM,
      to: TO,
      amount: "1",
      slippageBps: 50,
      sender: SENDER,
      mode: "exactIn",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      mocks.quotes.mock.calls[1]?.[0].config.aggregators.map((provider: { name(): string }) =>
        provider.name()
      )
    ).toContain("0x");
    expect(mocks.simulate).toHaveBeenCalled();
  });

  it("records only safe 0x gateway diagnostics", async () => {
    const { logger } = await import("../logger.js");
    const { fetchZeroXPrice } = await import("../zero-x-price.js");
    const info = vi.spyOn(logger, "info");
    const apiKey = "secret-fixture-key";
    const requestId = "782779626a71a6635723d2746f94013c";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json(
        { message: `Rejected credential ${apiKey}`, request_id: requestId },
        { status: 403 }
      )
    );
    const result = await fetchZeroXPrice(
      apiKey,
      { chainId: 1, inputToken: FROM, outputToken: TO, inputAmount: 1000000n, slippageBps: 50 },
      1000
    );
    expect(result).toMatchObject({
      success: false,
      provider: "0x",
      error: { message: "0x API request failed with status 403" },
    });
    expect(info).toHaveBeenCalledWith(
      { status: 403, upstreamRequestId: requestId },
      "0x API rejected the quote request"
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain(apiKey);
  });

  it("returns unsimulated provider prices without calldata when disconnected", async () => {
    const { response, body } = await call({ sender: "", to: TO });
    expect(response.status).toBe(200);
    expect(QuoteResponseSchema.parse(body)).toMatchObject({
      simulation_basis: "wallet_balance",
      wallet_readiness: "unchecked",
      recommendation: "kyberswap",
      recommendation_basis: "raw_amount",
      failures: [],
    });
    expect(body.quotes.map((q: { provider: string }) => q.provider)).toEqual([
      "kyberswap",
      "curve",
    ]);
    for (const result of body.quotes)
      expect(result).toMatchObject({
        sender: null,
        execution: null,
        simulation_status: "not_run",
        simulation_reason: "Preview quote; wallet simulation not run.",
        input_amount_raw: "1000000",
        output_amount_raw: "1000000000000000000",
        gas_used: null,
        gas_cost_native: null,
        net_value_usd: null,
      });
    expect(mocks.simulate).not.toHaveBeenCalled();
    expect(mocks.balance).not.toHaveBeenCalled();
  });
  it("delegates wallet simulation to the SDK without app balance overrides", async () => {
    const { body } = await call();
    expect(mocks.simulate).toHaveBeenCalledTimes(2);
    expect(mocks.simulate.mock.calls[0]?.[0]).toEqual({
      client: expect.any(Object),
      swap: expect.objectContaining({ swapperAccount: SENDER }),
      quote: expect.objectContaining({ provider: "kyberswap" }),
    });
    expect(body.quotes[0]).toMatchObject({
      sender: SENDER,
      simulation_status: "succeeded",
      simulation_reason: null,
      execution: { to: ROUTER, data: "0xabcdef", value: "0" },
    });
    expect(mocks.balance).not.toHaveBeenCalled();
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it.each(["exactIn"])(
    "removes %s prices when the SDK reports insufficient tokens",
    async (mode) => {
      mocks.simulate.mockImplementation(async ({ quote }: { quote: Quote }) => ({
        ...quote,
        simulation: { success: false, error: new Error("Insufficient token balance") },
      }));
      const { body } = await call({ mode });
      expect(body.quotes).toEqual([]);
      expect(body.failures).toMatchObject([
        {
          provider: "kyberswap",
          stage: "simulation",
          error: { message: "Insufficient token balance" },
        },
        {
          provider: "curve",
          stage: "simulation",
          error: { message: "Insufficient token balance" },
        },
      ]);
      expect(body.recommendation_basis).toBe("none");
      expect(body.recommendation).toBeNull();
      expect(body.recommendation_reason).toContain("No verified route");
      expect(mocks.preview).not.toHaveBeenCalled();
    }
  );
  it("does not retry a failed wallet provider with another account", async () => {
    mocks.quotes.mockResolvedValue([
      { success: false, provider: "curve", error: new Error("No route") },
    ]);
    const { body } = await call();
    expect(body.quotes).toEqual([]);
    expect(body.failures[0]).toMatchObject({
      provider: "curve",
      stage: "quote",
      error: { message: "No route" },
    });
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it("redacts failed simulation diagnostics and removes the price", async () => {
    vi.stubEnv("RPC_URL_1", "https://rpc.example/private-secret");
    mocks.simulate.mockRejectedValue(new Error("https://rpc.example/private-secret failed"));
    const { body } = await call();
    expect(body.quotes).toEqual([]);
    expect(body.failures[0]).toMatchObject({ provider: "kyberswap", stage: "simulation" });
    expect(JSON.stringify(body)).not.toContain("private-secret");
  });
  it("does not expose failed swap calldata or a price in simulation diagnostics", async () => {
    mocks.quotes.mockResolvedValue([quote()]);
    mocks.simulate.mockRejectedValue(
      new Error("Simulation reverted on the following calls (block=123):\n0xabcdef")
    );
    const { body } = await call();
    expect(body.quotes).toEqual([]);
    expect(body.failures).toMatchObject([
      {
        provider: "kyberswap",
        stage: "simulation",
        error: { message: expect.stringContaining("reverted") },
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("0xabcdef");
  });
  it("keeps valid routes when another simulation or provider fails", async () => {
    mocks.simulate.mockRejectedValueOnce(new Error("Swap reverted"));
    mocks.quotes.mockResolvedValue([
      quote(),
      quote("curve"),
      {
        success: false,
        provider: "relay",
        error: Object.assign(new Error("No route"), { code: "NO_ROUTE" }),
      },
    ]);
    const { body } = await call();
    expect(body.quotes.map((q: { provider: string }) => q.provider)).toEqual(["curve"]);
    expect(body.failures).toMatchObject([
      { provider: "kyberswap", stage: "simulation", error: { message: "Swap reverted" } },
      { provider: "relay", stage: "quote", error: { message: "No route", code: "NO_ROUTE" } },
    ]);
  });
  it("excludes providers without verified Exact Output execution", async () => {
    mocks.filterProviders.mockReturnValue(true);
    const { body } = await call({ mode: "exactOut" });
    expect(body.quotes).toEqual([]);
    expect(body.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: "curve",
          stage: "quote",
          error: expect.objectContaining({ code: "EXACT_OUTPUT_UNAVAILABLE" }),
        }),
      ])
    );
    expect(mocks.simulate).not.toHaveBeenCalled();
  });
  it("obtains conversion rates from provider quotes without token funding or simulation", async () => {
    mocks.rate.mockResolvedValue([
      quote("curve", 10n ** 18n, 500000000000000n),
      quote("kyberswap", 10n ** 18n, 400000000000000n),
    ]);
    const { body } = await call({ to: TO });
    expect(body.quotes[0]).toMatchObject({
      trade_value_native: "0.0005",
      net_value_native: "0.00044",
    });
    expect(body.recommendation_basis).toBe("gas_adjusted");
    expect(QuoteResponseSchema.parse(body).gas_adjusted_rate).toEqual({
      native_raw_per_token: "500000000000000",
      native_decimals: 18,
      token_decimals: 18,
    });
    expect(mocks.simulate).toHaveBeenCalledTimes(2);
    expect(mocks.balance).not.toHaveBeenCalled();
  });
  it.each(["exactIn"])(
    "runs %s trade quotes and ETH valuation concurrently and waits for both",
    async (mode) => {
      const trade = Promise.withResolvers<ReturnType<typeof quote>[]>();
      const valuation = Promise.withResolvers<ReturnType<typeof quote>[]>();
      mocks.quotes.mockReturnValue(trade.promise);
      mocks.rate.mockReturnValue(valuation.promise);
      const { quoteRoutes } = await import("../quotes.js");
      let settled = false;
      const response = quoteRoutes({
        chainId: 1,
        from: FROM,
        to: TO,
        amount: "1",
        slippageBps: 50,
        sender: SENDER,
        mode: mode as "exactIn" | "exactOut",
      }).then((result) => {
        settled = true;
        return result;
      });
      try {
        await vi.waitFor(() => {
          expect(mocks.quotes).toHaveBeenCalledTimes(1);
          expect(mocks.rate).toHaveBeenCalledTimes(1);
        });
        expect(mocks.rate).toHaveBeenCalledWith(
          expect.objectContaining({
            swap: expect.objectContaining({
              inputToken: mode === "exactOut" ? FROM : TO,
              outputToken: WETH,
              inputAmount: mode === "exactOut" ? 1000000n : 10n ** 18n,
              swapperAccount: PREVIEW,
            }),
          })
        );
        expect(settled).toBe(false);
        // Exercise both completion orders without timing-based latency assertions.
        if (mode === "exactIn") {
          trade.resolve([quote()]);
          await vi.waitFor(() => expect(mocks.simulate).toHaveBeenCalledTimes(1));
        } else {
          valuation.resolve([quote("curve", 1000000n, 500000000000000n)]);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        expect(settled).toBe(false);
      } finally {
        trade.resolve([quote()]);
        valuation.resolve([
          quote("curve", mode === "exactOut" ? 1000000n : 10n ** 18n, 500000000000000n),
        ]);
      }
      const body = await response;
      expect(body.recommendation_basis).toBe("gas_adjusted");
      expect(body.quotes[0]).toMatchObject({
        simulation_status: "succeeded",
        trade_value_native: "0.0005",
        net_value_native: mode === "exactOut" ? "0.00056" : "0.00044",
      });
    }
  );
  it.each(["exactIn"])(
    "returns failed %s trades without waiting for ETH valuation",
    async (mode) => {
      const valuation = Promise.withResolvers<ReturnType<typeof quote>[]>();
      mocks.rate.mockReturnValue(valuation.promise);
      mocks.quotes.mockResolvedValue([
        { success: false, provider: "curve", error: new Error("No route") },
      ]);
      const { quoteRoutes } = await import("../quotes.js");
      let settled = false;
      const response = quoteRoutes({
        chainId: 1,
        from: FROM,
        to: TO,
        amount: "1",
        slippageBps: 50,
        mode: mode as "exactIn" | "exactOut",
      }).then((result) => {
        settled = true;
        return result;
      });
      try {
        await vi.waitFor(() => {
          expect(mocks.rate).toHaveBeenCalledTimes(1);
          expect(settled).toBe(true);
        });
        expect(await response).toMatchObject({
          quotes: [],
          failures: [{ provider: "curve", stage: "quote" }],
          recommendation: null,
          recommendation_basis: "none",
        });
      } finally {
        valuation.resolve([]);
        await response;
      }
    }
  );
  it("retains trade quotes when concurrent ETH valuation fails", async () => {
    mocks.rate.mockRejectedValue(new Error("Reference price unavailable"));
    const { body } = await call({ to: TO });
    expect(body.quotes).toHaveLength(2);
    expect(body.quotes[0]).toMatchObject({
      simulation_status: "succeeded",
      trade_value_native: null,
      net_value_native: null,
    });
    expect(body.recommendation_basis).toBe("raw_amount");
  });
  it("reports nested diagnostic fields through shared credential redaction", async () => {
    vi.stubEnv("RPC_URL_1", "https://rpc.example/private-secret");
    const cause = Object.assign(new Error("https://rpc.example/private-secret"), { code: -32000 });
    mocks.quotes.mockResolvedValue([
      {
        success: false,
        provider: "curve",
        error: Object.assign(new Error("Provider failed", { cause }), {
          name: "QuoteError",
          code: "RPC_FAILURE",
          details: { cause, rpcUrl: "https://rpc.example/private-secret" },
        }),
      },
    ]);
    const { body } = await call();
    expect(body.failures[0].error).toMatchObject({
      name: "QuoteError",
      message: "Provider failed",
      code: "RPC_FAILURE",
      cause: { code: -32000 },
      details: { rpcUrl: "[REDACTED]" },
    });
    expect(JSON.stringify(body)).not.toContain("private-secret");
    expect(body.recommendation).toBeNull();
    expect(body.recommendation_basis).toBe("none");
  });
  it("omits approvals for native input", async () => {
    const { body } = await call({
      from: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
      sender: SENDER,
    });
    expect(body.quotes[0].execution.approval).toBeNull();
  });
  it.each([
    ["exactIn", FROM, 6],
    ["exactIn", WBTC, 8],
    ["exactIn", WETH, 18],
    ["exactOut", FROM, 6],
    ["exactOut", WBTC, 8],
    ["exactOut", WETH, 18],
  ] as const)(
    "rejects %s amounts beyond %s precision (%i decimals)",
    async (mode, token, decimals) => {
      const { response, body } = await call({
        mode,
        ...(mode === "exactIn" ? { from: token, to: TO } : { from: TO, to: token }),
        amount: `1.${"0".repeat(decimals)}9`,
      });
      expect(response.status).toBe(400);
      expect(body).toMatchObject({ error: expect.stringContaining(`${decimals} decimal places`) });
      expect(mocks.quotes).not.toHaveBeenCalled();
      expect(mocks.preview).not.toHaveBeenCalled();
      expect(mocks.rate).not.toHaveBeenCalled();
    }
  );

  it.each([
    [FROM, 6, 1_000_001n],
    [WBTC, 8, 100_000_001n],
    [WETH, 18, 1_000_000_000_000_000_001n],
  ] as const)(
    "preserves the smallest unit and accepts trailing zeros for %s",
    async (from, decimals, raw) => {
      const { response } = await call({
        from,
        to: TO,
        amount: `1.${"0".repeat(decimals - 1)}100`,
      });
      expect(response.status).toBe(200);
      expect(mocks.quotes).toHaveBeenCalledWith(
        expect.objectContaining({ swap: expect.objectContaining({ inputAmount: raw }) })
      );
    }
  );

  it.each(["0.0000004", "1e2"])("returns 400 for an invalid USDC input of %s", async (amount) => {
    const { response } = await call({ amount });
    expect(response.status).toBe(400);
    expect(mocks.quotes).not.toHaveBeenCalled();
    expect(mocks.preview).not.toHaveBeenCalled();
  });

  it("returns an Exact Output preview from the common Flashprofits endpoint", async () => {
    const base = "https://flashprofits.example";
    vi.stubEnv("FLASHPROFITS_BASE_URL", base);
    const upstream = vi.fn((url: URL) => {
      expect(url.pathname).toBe("/api/v3/swap-quote");
      expect(url.searchParams.get("outputAmount")).toBe("1000000000000000000");
      expect(url.searchParams.get("slippageBps")).toBe("50");
      expect(url.searchParams.has("walletExecution")).toBe(false);
      expect(url.searchParams.has("executionAccount")).toBe(false);
      return Response.json({
        blockNumber: 100,
        routers: flashprofitsRouters,
        blockHash: `0x${"a".repeat(64)}`,
        "amount-flow-highs": { status: "unavailable", reason: "No route" },
        "single-hop-direct": {
          status: "quoted",
          route: {
            inputAmount: "1000001",
            outputAmount: "1000000000000000000",
            maxInputAmount: "1005002",
            deadlineBlock: 103,
            nodes: [{ token: FROM }, { token: WETH }],
            legs: [{ inputToken: FROM, outputToken: WETH, inputAmount: "1000001", source: "pool" }],
          },
        },
      });
    });
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(String(input));
      if (url.origin !== base) return original(input, init);
      if (url.pathname === "/api/v1/blocked-tokenlist.json")
        return Promise.resolve(new Response(null, { status: 404 }));
      return Promise.resolve(upstream(url));
    });
    const { body } = await call({ mode: "exactOut", provider: "Flashprofits Direct", sender: "" });
    expect(upstream).toHaveBeenCalledOnce();
    expect(body.quotes).toMatchObject([
      {
        provider: "Flashprofits Direct",
        mode: "exactOut",
        execution: null,
        output_amount_raw: "1000000000000000000",
        input_amount_raw: "1000001",
        max_input_amount_raw: "1005002",
      },
    ]);
  });
  it.each(["/compare", "/quote-curve"])("removes %s", async (path) => {
    expect((await call({}, path)).response.status).toBe(404);
  });
  it("exposes native metadata independently of token lists", async () => {
    const { body } = await call({}, "/config");
    expect(body.nativeAssets["1"]).toMatchObject({
      symbol: "ETH",
      decimals: 18,
      chainId: 1,
      address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
    });
    expect(body.nativeAssets["56"].symbol).toBe("BNB");
  });
});

describe("ranking all providers together", () => {
  it.each([10, 8453, 42161])(
    "uses raw amounts on chain %s when full rollup fees are unavailable",
    async (chainId) => {
      const { body } = await call({ chainId, to: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" });
      expect(body.quotes).toHaveLength(2);
      expect(body.recommendation_basis).toBe("raw_amount");
      expect(body.recommendation_reason).toContain("comparable gas");
    }
  );
  it("can prefer a lower-output route after gas, even within former Spandex providers", async () => {
    mocks.quotes.mockResolvedValue([
      quote("kyberswap", 1n, 1000000000000000000n, 1000000n),
      quote("nordstern", 1n, 999900000000000000n, 10000n),
      quote("curve", 1n, 900000000000000000n),
    ]);
    const { body } = await call();
    expect(body.recommendation).toBe("nordstern");
    expect(body.recommendation_basis).toBe("gas_adjusted");
    expect(body.quotes.map((q: { provider: string }) => q.provider)).toEqual([
      "nordstern",
      "kyberswap",
      "curve",
    ]);
  });
  it.each(["missing gas", "missing price", "missing conversion"])(
    "uses one raw basis for every candidate with %s",
    async (reason) => {
      mocks.quotes.mockResolvedValue([
        quote("kyberswap", 1n, 1000000000000000000n, 1000000n),
        quote("nordstern", 1n, 999900000000000000n, 10000n),
        quote("curve", 1n, 900000000000000000n, reason === "missing gas" ? null : 10000n),
      ]);
      if (reason === "missing price") mocks.gas.mockRejectedValue(new Error("Gas RPC unavailable"));
      const { body } = await call(reason === "missing conversion" ? { to: TO } : {});
      expect(body.recommendation_basis).toBe("raw_amount");
      expect(body.recommendation).toBe("kyberswap");
      expect(body.recommendation_reason).toContain("simulated wallet routes by raw output");
      if (reason === "missing gas") expect(body.gas_adjusted_rate?.token_decimals).toBe(18);
      else expect(body.gas_adjusted_rate).toBeUndefined();
    }
  );
  it("breaks equal-value ties by provider configuration order", async () => {
    mocks.quotes.mockResolvedValue([quote("curve"), quote("nordstern"), quote("kyberswap")]);
    const { body } = await call();
    expect(body.quotes.map((q: { provider: string }) => q.provider)).toEqual([
      "kyberswap",
      "nordstern",
      "curve",
    ]);
  });
  it("compares amounts above Number precision exactly", async () => {
    mocks.quotes.mockResolvedValue([
      quote("kyberswap", 1n, 9007199254740992000000000000000000n),
      quote("curve", 1n, 9007199254740992000000000000000001n),
    ]);
    expect((await call()).body.recommendation).toBe("curve");
  });
});

describe("remaining approval costs", () => {
  const OTHER_ROUTER = "0x5555555555555555555555555555555555555555";
  it.each(["exactIn"])("ranks %s with only the approvals this wallet still needs", async (mode) => {
    const approved = quote(
      "curve",
      mode === "exactIn" ? 1000000n : 1000020000000000000n,
      mode === "exactIn" ? 999980000000000000n : 1000000000000000000n
    );
    const unapproved = {
      ...quote("kyberswap", mode === "exactIn" ? 1000000n : 1000000000000000000n),
      approval: { token: FROM, spender: OTHER_ROUTER },
    };
    mocks.quotes.mockResolvedValue([unapproved, approved]);
    mocks.allowance.mockImplementation(async ({ args }: { args: string[] }) =>
      args[1] === ROUTER ? approved.inputAmount : 0n
    );
    const query = {
      sender: SENDER,
      mode,
      ...(mode === "exactOut" ? { from: WETH, to: TO } : {}),
    };
    const { body } = await call(query);
    expect(body.recommendation).toBe("curve");
    expect(body.recommendation_basis).toBe("gas_adjusted");
    expect(body.quotes).toMatchObject([
      {
        provider: "curve",
        gas_used: "10000",
        approval_gas_used: "0",
        approval_gas_cost_native: "0",
        gas_cost_native: "0.00001",
      },
      {
        provider: "kyberswap",
        gas_used: "10000",
        approval_gas_used: "50000",
        approval_gas_cost_native: "0.00005",
        gas_cost_native: "0.00006",
      },
    ]);
    expect(body.quotes[0].net_value_native).toBe(mode === "exactIn" ? "0.99997" : "1.00003");
    expect(mocks.allowance).toHaveBeenCalledWith(
      expect.objectContaining({ address: FROM, args: [SENDER, OTHER_ROUTER], blockNumber: 100n })
    );
    expect(mocks.approvalGas).toHaveBeenCalledTimes(1);
    expect(mocks.approvalGas).toHaveBeenCalledWith(
      expect.objectContaining({
        account: SENDER,
        to: FROM,
        blockNumber: 100n,
        data: `0x095ea7b3${OTHER_ROUTER.slice(2).padStart(64, "0")}${"f".repeat(64)}`,
      })
    );
    mocks.allowance.mockResolvedValue(2n ** 256n - 1n);
    const refreshed = (await call(query)).body;
    expect(refreshed.recommendation).toBe("kyberswap");
    expect(
      refreshed.quotes.every((q: { approval_gas_used: string }) => q.approval_gas_used === "0")
    ).toBe(true);
  });
  it("checks allowances for an empty wallet without simulating or ranking the swap", async () => {
    mocks.balance.mockResolvedValue(0n);
    mocks.quotes.mockResolvedValue([
      quote("kyberswap"),
      { ...quote("curve"), approval: { token: FROM, spender: OTHER_ROUTER } },
    ]);
    mocks.allowance.mockImplementation(async ({ args }: { args: string[] }) =>
      args[1] === ROUTER ? 1000000n : 0n
    );
    const { body } = await call({ approvalOnly: "true" });
    const result = QuoteResponseSchema.parse(body);
    expect(mocks.simulate).not.toHaveBeenCalled();
    expect(mocks.balance).not.toHaveBeenCalled();
    expect(mocks.allowance).toHaveBeenCalledWith(
      expect.objectContaining({ address: FROM, args: [SENDER, OTHER_ROUTER] })
    );
    expect(result.recommendation).toBeNull();
    expect(result.recommendation_basis).toBe("none");
    expect(result.quotes).toMatchObject([
      { provider: "kyberswap", approval_gas_used: "0" },
      {
        provider: "curve",
        approval_gas_used: "50000",
        approval_gas_cost_native: "0.00005",
        approval_gas_cost_usd: "0.1",
      },
    ]);
    for (const route of result.quotes) {
      expect(route).toMatchObject({
        sender: SENDER,
        simulation_status: "not_run",
        execution: null,
        gas_used: null,
        gas_cost_native: null,
        net_value_native: null,
      });
    }
  });
  it.each([
    { sender: "", approvalOnly: "true" },
    { sender: SENDER, approvalOnly: "yes" },
  ])("rejects invalid approval checks %j", async (query) => {
    expect((await call(query)).response.status).toBe(400);
    expect(mocks.quotes).not.toHaveBeenCalled();
  });
  it("reads the new wallet's allowance instead of reusing the previous wallet's", async () => {
    mocks.allowance.mockImplementation(async ({ args }: { args: string[] }) =>
      args[0] === SENDER ? 1000000n : 0n
    );
    expect((await call({ sender: SENDER })).body.quotes[0].approval_gas_used).toBe("0");
    expect((await call({ sender: OTHER_ROUTER })).body.quotes[0].approval_gas_used).toBe("50000");
    expect(mocks.allowance).toHaveBeenCalledWith(
      expect.objectContaining({ args: [OTHER_ROUTER, ROUTER] })
    );
  });
  it("estimates approval when a nonzero allowance is below this route's input", async () => {
    mocks.allowance.mockResolvedValue(999999n);
    const { body } = await call({ sender: SENDER });
    expect(body.quotes[0].approval_gas_used).toBe("50000");
    // Shared token/spender estimates are reused within this response only.
    expect(mocks.approvalGas).toHaveBeenCalledTimes(1);
  });
  it.each(["allowance", "approval estimate", "invalid estimate", "metadata"])(
    "falls back fairly when %s is unavailable",
    async (missing) => {
      if (missing === "allowance") mocks.allowance.mockRejectedValue(new Error("RPC unavailable"));
      if (missing === "approval estimate")
        mocks.approvalGas.mockRejectedValue(new Error("Approval reverted"));
      if (missing === "invalid estimate") mocks.approvalGas.mockResolvedValue(0n);
      if (missing === "metadata")
        mocks.quotes.mockResolvedValue([{ ...quote(), approval: undefined }]);
      const { body } = await call({ sender: SENDER });
      expect(body.quotes[0]).toMatchObject({
        gas_used: "10000",
        approval_gas_used: null,
        gas_cost_native: null,
        net_value_native: null,
      });
      expect(body.recommendation_basis).toBe("raw_amount");
    }
  );
  it("never estimates or charges approvals for native input", async () => {
    const { body } = await call({
      from: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
      sender: SENDER,
    });
    expect(body.quotes[0]).toMatchObject({ approval_gas_used: "0", gas_cost_native: "0.00001" });
    expect(mocks.allowance).not.toHaveBeenCalled();
    expect(mocks.approvalGas).not.toHaveBeenCalled();
  });
  it("omits wallet approval costs for disconnected previews", async () => {
    const { body } = await call({ sender: "", to: TO });
    expect(body.quotes[0]).toMatchObject({
      sender: null,
      approval_gas_used: null,
      gas_cost_native: null,
    });
  });
});

describe("display-only USD conversion", () => {
  it.each(["exactIn"])("preserves %s ranking across USD rates and outages", async (mode) => {
    mocks.quotes.mockResolvedValue([
      quote("kyberswap", 1000000000000000000n, 1000000000000000000n, 1000000n),
      quote(
        "curve",
        1000100000000000000n,
        mode === "exactOut" ? 1000000000000000000n : 999900000000000000n,
        10000n
      ),
    ]);
    const query: Record<string, string> =
      mode === "exactOut" ? { mode, from: WETH, to: TO } : { mode };
    const original = (await call(query)).body;
    expect(original.recommendation).toBe("curve");
    expect(original.usd_conversion.native_price_usd).toBe("2000");
    expect(original.quotes[0].net_value_usd).toBe(mode === "exactOut" ? "2000.32" : "1999.68");
    expect(original.quotes[0].gas_cost_usd).toBe("0.12");
    expect(original.quotes[0].approval_gas_cost_usd).toBe("0.1");
    for (const conversion of [
      null,
      {
        price: 0.000001,
        timestamp: Math.floor(Date.now() / 1000),
      },
    ]) {
      mocks.usd.mockResolvedValue({ native: conversion, input: null, output: null });
      const next = (await call(query)).body;
      expect(next.recommendation).toBe(original.recommendation);
      expect(next.recommendation_basis).toBe(original.recommendation_basis);
      expect(
        next.quotes.map((q: { provider: string; net_value_native: string }) => [
          q.provider,
          q.net_value_native,
        ])
      ).toEqual(
        original.quotes.map((q: { provider: string; net_value_native: string }) => [
          q.provider,
          q.net_value_native,
        ])
      );
      if (conversion === null) expect(next.quotes[0].net_value_usd).toBeNull();
    }
  });
  it("keeps available USD gas costs but omits adjusted USD totals for raw rankings", async () => {
    const { body } = await call({ to: TO });
    expect(body.recommendation_basis).toBe("raw_amount");
    expect(body.quotes[0]).toMatchObject({
      gas_cost_usd: "0.12",
      approval_gas_cost_usd: "0.1",
      trade_value_usd: null,
      net_value_usd: null,
    });
  });
  it("charges zero USD for approvals that are already sufficient", async () => {
    mocks.allowance.mockResolvedValue(2n ** 256n - 1n);
    const { body } = await call({ sender: SENDER });
    expect(body.quotes[0]).toMatchObject({
      approval_gas_cost_usd: "0",
      gas_cost_usd: "0.02",
      net_value_usd: "1999.98",
    });
  });
  it("rejects a conversion that became stale while quotes were loading", async () => {
    mocks.usd.mockResolvedValue({
      native: { price: 2000, timestamp: Math.floor(Date.now() / 1000) - 601 },
      input: null,
      output: null,
    });
    const { body } = await call();
    expect(body.usd_conversion).toBeNull();
    expect(body.quotes[0].net_value_usd).toBeNull();
    expect(body.recommendation_basis).toBe("gas_adjusted");
  });
});

it.each(["exactIn"])("checks the actual simulated %s amounts per route", async (mode) => {
  const source = { timestamp: Math.floor(Date.now() / 1000), confidence: 0.99 };
  mocks.usd.mockResolvedValue({
    native: null,
    input: { ...source, price: 1 },
    output: { ...source, price: 2 },
  });
  mocks.quotes.mockResolvedValue([
    quote("kyberswap", 4000000n, 2n * 10n ** 18n),
    quote("curve", 5000000n, 2n * 10n ** 18n),
  ]);
  mocks.simulate.mockImplementation(async ({ quote }: { quote: SimulatedQuote }) =>
    quote.provider === "curve"
      ? { ...quote, simulation: { ...quote.simulation, outputAmount: 10n ** 18n } }
      : quote
  );
  const { body } = await call({ to: TO, mode });
  expect(QuoteResponseSchema.parse(body).quotes).toMatchObject([
    {
      provider: "kyberswap",
      defillama_price_check: { worse_than_reference: false, shortfall_bps: 0, shortfall_usd: "0" },
    },
    {
      provider: "curve",
      defillama_price_check: {
        worse_than_reference: true,
        shortfall_bps: 6000,
        shortfall_usd: "3",
      },
    },
  ]);
  expect(body.recommendation).toBe("kyberswap");
});
