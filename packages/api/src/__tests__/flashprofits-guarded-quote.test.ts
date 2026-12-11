import { afterEach, expect, it, vi } from "vitest";
import { fetchFlashprofitsPrices } from "../flashprofits.js";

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
  const fetch = vi.fn(async () =>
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

afterEach(() => vi.unstubAllGlobals());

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
