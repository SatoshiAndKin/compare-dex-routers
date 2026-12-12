import { afterEach, expect, it, vi } from "vitest";
import type { SwapParams } from "@spandex/core";
import {
  decodeFunctionData,
  encodeFunctionData,
  parseAbi,
  zeroAddress,
  zeroHash,
  type PublicClient,
} from "viem";
import { settlementAbi } from "../flashprofits-exact-output.js";
import { simulateFlashprofitsTrade } from "../flashprofits-simulation.js";
import { canRequestVeloraBuy, fetchVeloraBuy } from "../velora-exact-output.js";

const hashes = vi.hoisted(() => ({
  "0x01": `0x${"aa".repeat(32)}`,
  "0x02": "0x4cab3b67517db4f72f0915830b95a55f87bd2a2e3e11821c34abbdc3969ea60e",
  "0x03": "0x7849fbe0b2fbd36a488919bc987006d9e2ab80db42f95ea6542c44ddee8f1063",
}));
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  keccak256: (code: keyof typeof hashes) => hashes[code],
}));
vi.mock("../flashprofits-simulation.js", () => ({ simulateFlashprofitsTrade: vi.fn() }));

const augustus = "0x6A000F20005980200259B80c5102003040001068";
const executor = "0xa000B020C290d000020AaC04026B5306d60050F0";
const ether = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const weth = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const settlement = "0x1111111111111111111111111111111111111111";
const bridge = "0x2222222222222222222222222222222222222222";
const input = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const output = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0";
const wallet = "0x3333333333333333333333333333333333333333";
const swap: Extract<SwapParams, { mode: "targetOut" }> = {
  chainId: 1,
  mode: "targetOut",
  inputToken: input,
  outputToken: output,
  outputAmount: 10n ** 19n,
  slippageBps: 1,
  swapperAccount: wallet,
};
const quoted = 18_859_997_970n;
const cap = 18_861_883_970n;
const buyAbi = parseAbi([
  "function swapExactAmountOut(address executor, (address srcToken, address destToken, uint256 fromAmount, uint256 toAmount, uint256 quotedAmount, bytes32 metadata, address beneficiary) order, uint256 partnerAndFee, bytes permit, bytes executorData)",
]);

function fixture({
  overCap = false,
  nativeInput = false,
  nativeOutput = false,
  valueOverCap = false,
  preview = false,
  maxHops,
}: {
  overCap?: boolean;
  nativeInput?: boolean;
  nativeOutput?: boolean;
  valueOverCap?: boolean;
  preview?: boolean;
  maxHops?: number;
} = {}) {
  const srcToken = nativeInput ? ether : input;
  const destToken = nativeOutput ? ether : output;
  const requested: typeof swap = {
    ...swap,
    inputToken: nativeInput ? zeroAddress : input,
    outputToken: destToken,
  };
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ADDRESS", settlement);
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", hashes["0x01"]);
  const priceRoute = {
    blockNumber: 26_595_859,
    network: 1,
    version: "6.2",
    side: "BUY",
    srcToken,
    destToken,
    srcAmount: quoted.toString(),
    destAmount: swap.outputAmount.toString(),
    contractAddress: augustus,
    tokenTransferProxy: augustus,
    contractMethod: "swapExactAmountOut",
    bestRoute: [
      {
        swaps: [
          {
            srcToken,
            destToken,
            swapExchanges: [
              {
                exchange: nativeOutput ? "uniswapv4" : "aerocl",
                srcAmount: quoted.toString(),
                poolAddresses: [settlement, nativeOutput ? zeroHash : wallet],
                data: {
                  path: [
                    { tokenIn: nativeInput ? weth : input, tokenOut: bridge },
                    { tokenIn: bridge, tokenOut: nativeOutput ? zeroAddress : output },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const data = encodeFunctionData({
    abi: buyAbi,
    functionName: "swapExactAmountOut",
    args: [
      executor,
      {
        srcToken,
        destToken,
        fromAmount: overCap ? cap + 1n : cap,
        toAmount: swap.outputAmount,
        quotedAmount: quoted,
        metadata: zeroHash,
        beneficiary: wallet,
      },
      0n,
      "0x",
      "0x01",
    ],
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ priceRoute }))
    .mockResolvedValueOnce(
      Response.json({
        from: settlement,
        to: augustus,
        data,
        value: (nativeInput ? cap + BigInt(valueOverCap) : 0n).toString(),
      })
    );
  vi.stubGlobal("fetch", fetch);
  const readContract = vi.fn().mockResolvedValue(augustus);
  const client = {
    getCode: vi
      .fn()
      .mockResolvedValueOnce("0x01")
      .mockResolvedValueOnce("0x02")
      .mockResolvedValueOnce("0x03"),
    getBlock: vi
      .fn()
      .mockResolvedValue({ hash: zeroHash, timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
    readContract,
  } as unknown as PublicClient;
  const get = () =>
    fetchVeloraBuy(
      client,
      requested,
      { inputDecimals: nativeInput ? 18 : 6, outputDecimals: 18 },
      preview,
      1000,
      undefined,
      maxHops
    );
  return { get, fetch, readContract };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("offers execution only after verification and exact wallet simulation", async () => {
  const { get, fetch } = fixture();
  vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
    gas: 60n,
    gasUsed: 50n,
    approvalGasUsed: 1n,
    setupGasUsed: 0n,
    gasPrice: 3n,
    approvalReset: false,
    sent: 1n,
    received: swap.outputAmount,
    effects: "0x",
  });
  const quote = await get();
  expect(quote.success).toBe(true);
  if (!quote.success) throw quote.error;
  expect(quote.maxInputAmount).toBe(cap);
  expect(quote.route?.nodes).toContainEqual({ address: bridge });
  const tx = quote.walletExecution;
  if (!tx) throw new Error("Expected Velora wallet execution.");
  expect(tx.approval).toEqual({ token: input, spender: settlement });
  const decoded = decodeFunctionData({ abi: settlementAbi, data: tx.data as `0x${string}` });
  expect(decoded.args?.slice(0, 4)).toEqual([input, output, swap.outputAmount, cap]);
  expect(vi.mocked(simulateFlashprofitsTrade)).toHaveBeenCalledWith(
    expect.objectContaining({
      inputAmount: cap,
      outputAmount: swap.outputAmount,
      strictOutput: true,
    })
  );
  const request = fetch.mock.calls[1]?.[1];
  if (!request) throw new Error("Expected the request to build unsigned calldata.");
  const payload = JSON.parse(request.body);
  expect(payload).toMatchObject({
    srcAmount: cap.toString(),
    userAddress: settlement,
    receiver: wallet,
  });
});

it("rejects Velora calldata with a spend one raw unit above the approved cap", async () => {
  const { get } = fixture({ overCap: true });
  expect(await get()).toMatchObject({ success: false });
  expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
});

it("keeps execution unavailable when the deployed settlement lacks this venue", async () => {
  const { get, readContract } = fixture();
  readContract.mockRejectedValue(new Error("Unknown venue"));
  expect(await get()).toMatchObject({ success: false });
  expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
});

it("keeps Velora disabled without a configured runtime identity", () => {
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", "");
  expect(canRequestVeloraBuy(swap)).toBe(false);
});

it("returns at the quote deadline when the runtime check stalls", async () => {
  const { get, readContract } = fixture();
  readContract.mockReturnValue(new Promise(() => {}));
  expect(await get()).toMatchObject({ success: false });
  expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
});

it.each(["input", "output"])(
  "offers exact native %s through the distinct settlement venue",
  async (direction) => {
    const nativeInput = direction === "input";
    const { get, readContract } = fixture({ nativeInput, nativeOutput: !nativeInput });
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      gas: 60n,
      gasUsed: 50n,
      approvalGasUsed: 0n,
      setupGasUsed: 0n,
      gasPrice: 3n,
      approvalReset: false,
      sent: 1n,
      received: swap.outputAmount,
      effects: "0x",
    });
    const quote = await get();
    if (!quote.success) throw quote.error;
    const tx = quote.walletExecution;
    if (!tx) throw new Error("Expected native wallet execution.");
    expect(tx.value).toBe(nativeInput ? cap.toString() : "0");
    expect(tx.approval).toEqual(nativeInput ? null : { token: input, spender: settlement });
    const { args } = decodeFunctionData({ abi: settlementAbi, data: tx.data as `0x${string}` });
    expect(args?.slice(0, 4)).toEqual([
      nativeInput ? zeroAddress : input,
      nativeInput ? output : zeroAddress,
      swap.outputAmount,
      cap,
    ]);
    expect(readContract.mock.calls[0]?.[0].args[0]).toBe(39);
    expect(quote.route?.nodes).toContainEqual({ address: ether });
    expect(quote.route?.nodes).not.toContainEqual({ address: zeroAddress });
    if (nativeInput) {
      expect(quote.route?.edges[0]).toMatchObject({
        source: ether,
        target: weth,
        key: "WETH wrap",
      });
    } else {
      expect(quote.route?.edges.at(-1)).toMatchObject({ target: ether, address: undefined });
    }
  }
);

it("rejects a native payment higher than the encoded maximum input", async () => {
  const { get, readContract } = fixture({ nativeInput: true, valueOverCap: true });
  expect(await get()).toMatchObject({ success: false });
  expect(readContract).not.toHaveBeenCalled();
});

it("counts wrapping in the native path hop limit", async () => {
  const { get } = fixture({ nativeInput: true, preview: true, maxHops: 2 });
  expect(await get()).toMatchObject({ success: false });
});

it("rejects native previews until the deployed settlement supports the native venue", async () => {
  const { get, readContract } = fixture({ nativeInput: true, preview: true });
  readContract.mockRejectedValue(new Error("Unknown venue"));
  expect(await get()).toMatchObject({ success: false });
  expect(readContract.mock.calls[0]?.[0].args[0]).toBe(39);
});
