import { afterEach, describe, expect, it, vi } from "vitest";
import { type SwapParams } from "@spandex/core";
import {
  type Address,
  type Hex,
  type PublicClient,
  decodeFunctionData,
  keccak256,
  parseAbi,
  zeroAddress,
} from "viem";
import { fetchStrictExactOutput } from "../flashprofits-exact-output.js";
import { simulateFlashprofitsTrade } from "../flashprofits-simulation.js";

vi.mock("../flashprofits-simulation.js", () => ({
  simulateFlashprofitsTrade: vi.fn(),
}));

const native = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const usdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const hook = "0x47F1c7c7d5Bd2039d9D3a997d91569869edF1080";
const manager = "0x000000000004444c5dc75cB358380D2e3dE08A90";
const router = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const executor = "0x1111111111111111111111111111111111111111";
const wallet = "0x2222222222222222222222222222222222222222";
const blockHash = `0x${"aa".repeat(32)}`;
const swapAbi = parseAbi([
  "struct Branch { uint8 venue; bytes path; uint256 output; }",
  "function swap(address inputToken, address outputToken, uint256 exactOutput, uint256 maxInput, uint256 deadline, Branch[] branches) payable returns (uint256 spent)",
]);

function fixture(nativeInput: boolean, verifyHook = true) {
  const swap: Extract<SwapParams, { mode: "targetOut" }> = {
    chainId: 1,
    mode: "targetOut",
    inputToken: nativeInput ? native : usdc,
    outputToken: nativeInput ? usdc : native,
    outputAmount: nativeInput ? 1_000_000n : 1_000_000_000_000_000n,
    swapperAccount: wallet,
    slippageBps: 50,
  };
  const quoted = nativeInput ? 662_924_523_140_824n : 1_510_720n;
  const cap = (quoted * 10_050n + 9_999n) / 10_000n;
  const input = nativeInput ? zeroAddress : usdc;
  const output = nativeInput ? usdc : zeroAddress;
  const reversePath = `${output}80000000003c${hook.slice(2)}${input.slice(2)}`;
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ADDRESS", executor);
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", keccak256("0x61"));
  vi.stubEnv(
    "FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES",
    JSON.stringify({
      [manager]: keccak256("0x62"),
      ...(verifyHook ? { [hook]: keccak256("0x63") } : {}),
    })
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        blockNumber: 26594113,
        blockHash,
        route: {
          inputAmount: quoted.toString(),
          outputAmount: swap.outputAmount.toString(),
          maxInputAmount: cap.toString(),
          branches: [
            {
              venue: "uniswap_v4",
              reversePath,
              tokens: [input, output],
              pools: [hook],
              inputAmount: quoted.toString(),
              outputAmount: swap.outputAmount.toString(),
            },
          ],
        },
      })
    )
  );
  const getCode = vi.fn(async ({ address }: { address: Address }) => {
    if (address === executor) return "0x61";
    if (address.toLowerCase() === manager.toLowerCase()) return "0x62";
    if (address.toLowerCase() === hook.toLowerCase()) return "0x63";
    throw new Error("Unexpected runtime address");
  });
  const client = {
    getCode,
    getBlock: async () => ({ hash: blockHash, timestamp: 100n }),
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "router" ? router : manager,
  } as unknown as PublicClient;
  return { swap, client, getCode, cap, input, output, reversePath };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Flashprofits native strict settlement", () => {
  it.each([true, false])(
    "builds and simulates the native leg with native input=%s",
    async (nativeInput) => {
      const { swap, client, getCode, cap, input, output, reversePath } = fixture(nativeInput);
      vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
        received: swap.outputAmount,
        gasUsed: 200_000n,
        approvalGasUsed: 0n,
        gas: 240_000n,
        gasPrice: 100n,
        effects: zeroAddress,
      });
      const [quote] = await fetchStrictExactOutput(
        "https://flashprofits.example",
        swap,
        undefined,
        client
      );
      if (!quote?.success || !quote.walletExecution) throw new Error("Missing strict transaction");
      expect(getCode).toHaveBeenCalledWith({ address: hook.toLowerCase() });
      expect(quote.walletExecution.value).toBe(nativeInput ? cap.toString() : "0");
      expect(quote.walletExecution.approval).toEqual(
        nativeInput ? null : { token: usdc, spender: executor }
      );
      const decoded = decodeFunctionData({ abi: swapAbi, data: quote.walletExecution.data as Hex });
      expect(decoded.args?.slice(0, 5)).toEqual([input, output, swap.outputAmount, cap, 280n]);
      expect(decoded.args?.[5][0]).toMatchObject({ venue: 9, path: reversePath.toLowerCase() });
      expect(simulateFlashprofitsTrade).toHaveBeenCalledWith(
        expect.objectContaining({
          strictOutput: true,
          inputAmount: cap,
          nativeExecutionCost: 0n,
          assets: expect.arrayContaining([native, usdc]),
          approvals: nativeInput ? [] : [{ token: usdc, spender: manager.toLowerCase() }],
        })
      );
    }
  );

  it("keeps a price-only quote when the hook runtime has no configured hash", async () => {
    const { swap, client } = fixture(true, false);
    const [quote] = await fetchStrictExactOutput(
      "https://flashprofits.example",
      swap,
      undefined,
      client
    );
    expect(quote?.success).toBe(true);
    expect(quote).not.toHaveProperty("walletExecution");
    expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
  });
});

it.each([true, false])(
  "gates Pendle YT-to-PT on the static runtime hash=%s",
  async (verifyStatic) => {
    const market = "0x286bb984c3d96d010a6c77bebf1bb53c2a7edf43";
    const yt = "0x1c8a579700dfe72f5bd7e02a87f93f3947a5ce73";
    const pt = "0x33b18ef9e83c2339df924ee367177fa8fe1476f1";
    const staticRouter = "0x263833d47ea3fa4a30f269323aba6a107f9eb14c";
    const input = 45_426_556n;
    const cap = (input * 10_050n + 9_999n) / 10_000n;
    const output = 1_000_000n;
    const swap: Extract<SwapParams, { mode: "targetOut" }> = {
      chainId: 1,
      mode: "targetOut",
      inputToken: yt,
      outputToken: pt,
      outputAmount: output,
      swapperAccount: wallet,
      slippageBps: 50,
    };
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ADDRESS", executor);
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", keccak256("0x61"));
    vi.stubEnv(
      "FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES",
      JSON.stringify({
        [market]: keccak256("0x62"),
        [yt]: keccak256("0x62"),
        ...(verifyStatic ? { [staticRouter]: keccak256("0x62") } : {}),
      })
    );
    const encodedInput = input.toString(16).padStart(64, "0");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          blockNumber: 26594113,
          blockHash,
          route: {
            inputAmount: input.toString(),
            outputAmount: output.toString(),
            maxInputAmount: cap.toString(),
            branches: [
              {
                venue: "pendle_yt_to_pt",
                reversePath: `${pt}${market.slice(2)}0001${encodedInput}${yt.slice(2)}`,
                tokens: [yt, pt],
                pools: [market],
                inputAmount: input.toString(),
                outputAmount: output.toString(),
              },
            ],
          },
        })
      )
    );
    const getCode = vi.fn(async ({ address }: { address: Address }) =>
      address === executor ? "0x61" : "0x62"
    );
    const client = {
      getCode,
      getBlock: async () => ({ hash: blockHash, timestamp: 100n }),
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "router" ? router : market,
    } as unknown as PublicClient;
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      received: output,
      gasUsed: 200_000n,
      approvalGasUsed: 0n,
      gas: 240_000n,
      gasPrice: 100n,
      effects: zeroAddress,
    });
    const [quote] = await fetchStrictExactOutput(
      "https://flashprofits.example",
      swap,
      undefined,
      client
    );
    expect(quote?.success).toBe(true);
    expect(getCode).toHaveBeenCalledWith({ address: market });
    expect(getCode).toHaveBeenCalledWith({ address: yt });
    expect(getCode).toHaveBeenCalledWith({ address: staticRouter });
    expect(simulateFlashprofitsTrade).toHaveBeenCalledTimes(verifyStatic ? 1 : 0);
    if (verifyStatic) {
      expect(quote).toHaveProperty("walletExecution");
    } else {
      expect(quote).not.toHaveProperty("walletExecution");
    }
  }
);
