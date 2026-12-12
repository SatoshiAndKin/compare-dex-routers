import type { PublicClient } from "viem";
import { isEnabled } from "../feature-flags.js";
import { flashprofitsWallet } from "../flashprofits-wallet.js";
import { simulateFlashprofitsTrade } from "../flashprofits-simulation.js";
import { afterEach, expect, it, vi } from "vitest";
import { fetchFlashprofitsPrices } from "../flashprofits.js";

vi.mock("../feature-flags.js", () => ({ isEnabled: vi.fn(() => false) }));
vi.mock("../flashprofits-wallet.js", async (load) => ({
  ...(await load<typeof import("../flashprofits-wallet.js")>()),
  flashprofitsWallet: vi.fn(),
}));
vi.mock("../flashprofits-simulation.js", () => ({ simulateFlashprofitsTrade: vi.fn() }));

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

function mockQuote(overrides: Record<string, unknown> = {}, velora = false) {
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
      electric: velora ? unavailable : quoted,
      direct: unavailable,
      ...(velora && { velora: quoted }),
    })
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.mocked(isEnabled).mockReturnValue(false);
});

it("uses the common wallet quote endpoint for exact output", async () => {
  const fetch = mockQuote();
  const [result] = await fetchFlashprofitsPrices("https://flashprofits.example", request);
  expect(result).toMatchObject({
    success: true,
    provider: "Flashprofits Electric",
    inputAmount: 200n,
    outputAmount: 101n,
    maxInputAmount: 201n,
  });
  expect(fetch).toHaveBeenCalledWith(
    new URL(
      `https://flashprofits.example/api/v2/swap-quote?inputToken=${input}&outputToken=${output}&outputAmount=101&slippageBps=50`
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
    expect(result).toMatchObject({ success: false, provider: "Flashprofits Electric" });
  }
);

it("requests Velora BUY through the same client", async () => {
  const fetch = mockQuote({}, true);
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    undefined,
    3,
    "velora"
  );
  expect(result).toMatchObject({ provider: "velora", success: true, maxInputAmount: 201n });
  expect(fetch).toHaveBeenCalledWith(
    new URL(
      `https://flashprofits.example/api/v2/swap-quote?inputToken=${input}&outputToken=${output}&outputAmount=101&slippageBps=50&provider=velora&maxHops=3`
    ),
    expect.any(Object)
  );
});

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

it("simulates the official venue transaction without looking up a proxy", async () => {
  vi.mocked(isEnabled).mockImplementation((flag) => flag === "flashprofits_venue_direct");
  vi.mocked(simulateFlashprofitsTrade).mockResolvedValue(simulation);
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
  expect(flashprofitsWallet).not.toHaveBeenCalled();
  expect(simulateFlashprofitsTrade).toHaveBeenCalledWith(
    expect.objectContaining({
      inputAmount: 201n,
      venueDirect: true,
      setup: [],
    })
  );
});

it("does not simulate a venue transaction that belongs to another wallet", async () => {
  vi.mocked(isEnabled).mockReturnValue(true);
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
  expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
  expect(flashprofitsWallet).not.toHaveBeenCalled();
});

it("resolves a proxy only for AmountFlow and requests the identified route and head", async () => {
  vi.mocked(isEnabled).mockReturnValue(true);
  mockQuote({ walletExecution: { kind: "amountFlow", routeId } });
  const initialFetch = globalThis.fetch;
  const fetch = vi.fn(async (value: URL) => {
    const url = new URL(value);
    if (!url.searchParams.has("executionAccount")) return initialFetch(value);
    expect(url.searchParams.get("quoteBlockHash")).toBe(oldHead);
    expect(url.searchParams.get("executeRoute")).toBe(routeId);
    const first = await initialFetch(value);
    const response = await first.json();
    response.electric.route.execution = {
      account: proxy,
      plan: "0x04",
      nativeExecutionCost: "0",
      approvals: [],
    };
    return Response.json(response);
  });
  vi.stubGlobal("fetch", fetch);
  vi.mocked(flashprofitsWallet).mockResolvedValue({
    kind: "executor",
    account: proxy,
    interpreter: venue,
  });
  vi.mocked(simulateFlashprofitsTrade).mockResolvedValue(simulation);
  const [result] = await fetchFlashprofitsPrices(
    "https://flashprofits.example",
    request,
    undefined,
    directClient() as unknown as PublicClient
  );
  expect(result).toMatchObject({ walletExecution: { to: proxy } });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(flashprofitsWallet).toHaveBeenCalledTimes(1);
});

it.each([0n, 201n])(
  "checks existing Permit2 router permission before offering a trade (%s)",
  async (allowance) => {
    vi.mocked(isEnabled).mockReturnValue(true);
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue(simulation);
    const permit2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
    mockQuote({
      walletExecution: {
        kind: "direct",
        wallet: request.swapperAccount,
        deadlineTimestamp: 1036,
        transaction: {
          to: venue,
          data: "0x01234567",
          value: "0",
          approval: { token: input, spender: permit2 },
          permit2,
        },
      },
    });
    const client = directClient();
    client.readContract.mockResolvedValue([allowance, 1100, 0]);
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
        args: [request.swapperAccount, input, venue],
      })
    );
    if (allowance > 0n) {
      expect(result).toMatchObject({
        walletExecution: { approval: { token: input, spender: permit2 } },
      });
    } else {
      expect(result).toMatchObject({ walletSimulationError: expect.any(Error) });
      expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
    }
    expect(flashprofitsWallet).not.toHaveBeenCalled();
  }
);
