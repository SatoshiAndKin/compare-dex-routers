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
const threepool = "0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7";
const tricrypto2 = "0xd51a44d3fae010294c616388b506acda1bfaae46";
const skyLitePsm = "0xf6e72db5454dd049d0788e411b06cfaf16853042";
const fxBase = "0x65C9A641afCEB9C0E6034e558A319488FA0FA3be";
const fxUsd = "0x085780639CC2cACd35E474e71f4d000e2405d8f6";
const fxBaseImplementation = "0x9cfefd90d4c8428d4cbac9baaa6d52c6ba7897f9";
const ekuboCore = "0x00000000000014aA86C5d3c41765bb24e11bd701";
const ekuboRouter = "0xd26f20001a72a18c002b00e6710000d68700ce00";
const ekuboEthConfig = "00000000000000000000000000000000000000000020c49ba5e353f88000137c";
const fxSaveLlamma = "0x9d529d110c1339e9216c8781d56006440930f99b";
const crvUsd = "0xf939E0A03FB07F59A73314E73794Be0E57ac1b4E";
const fxSave = "0x7743e50F534a7f9F1791DdE7dCD89F7783Eefc39";
const dai = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const monolithPsm = "0x4ed5c72816abc1b67ac31ddabe31cff4a8c56a15";
const usds = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
const swanUsd = "0x9BF2B2F57A2968A0E81546Ed50cBbbb7C9d6e05E";
const usdt = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const manager = "0x000000000004444c5dc75cB358380D2e3dE08A90";
const router = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const executor = "0x1111111111111111111111111111111111111111";
const wallet = "0x2222222222222222222222222222222222222222";
const blockHash = `0x${"aa".repeat(32)}`;
const swapAbi = parseAbi([
  "struct Branch { uint8 venue; bytes path; uint256 output; }",
  "function swap(address inputToken, address outputToken, uint256 exactOutput, uint256 maxInput, uint256 deadline, Branch[] branches) payable returns (uint256 spent)",
]);

function fixture(
  nativeInput: boolean,
  verifyHook = true,
  venue: "uniswap_v4" | "curve_tricrypto2" | "curve_threepool" | "monolith_psm" = "uniswap_v4",
  threepoolIndices = "0102",
  fixedTarget?: Address
) {
  const legacy = venue === "curve_tricrypto2";
  const stableSwap = venue === "curve_threepool";
  const stable = legacy ? usdt : usdc;
  const pool = stableSwap ? threepool : legacy ? tricrypto2 : hook;
  const target =
    fixedTarget ??
    (venue === "monolith_psm"
      ? monolithPsm
      : stableSwap
        ? threepool
        : legacy
          ? tricrypto2
          : manager);
  const swap: Extract<SwapParams, { mode: "targetOut" }> = {
    chainId: 1,
    mode: "targetOut",
    inputToken: nativeInput ? native : stable,
    outputToken: stableSwap ? usdt : nativeInput ? stable : native,
    outputAmount: stableSwap ? 1_000_000_000n : nativeInput ? 1_000_000n : 1_000_000_000_000_000n,
    swapperAccount: wallet,
    slippageBps: 50,
  };
  const quoted = stableSwap ? 999_713_420n : nativeInput ? 662_924_523_140_824n : 1_510_720n;
  const cap = (quoted * 10_050n + 9_999n) / 10_000n;
  const input = nativeInput ? zeroAddress : stable;
  const output = stableSwap ? usdt : nativeInput ? stable : zeroAddress;
  const indices = stableSwap ? threepoolIndices : nativeInput ? "0200" : "0002";
  const reversePath =
    legacy || stableSwap
      ? `${output}${pool.slice(2)}${indices}${quoted.toString(16).padStart(64, "0")}${input.slice(2)}`
      : `${output}80000000003c${hook.slice(2)}${input.slice(2)}`;
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ADDRESS", executor);
  vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", keccak256("0x61"));
  vi.stubEnv(
    "FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES",
    JSON.stringify({
      [target]: keccak256("0x62"),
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
              venue,
              reversePath,
              tokens: [input, output],
              pools: [pool],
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
    if (address.toLowerCase() === target.toLowerCase()) return "0x62";
    if (address.toLowerCase() === hook.toLowerCase()) return "0x63";
    throw new Error("Unexpected runtime address");
  });
  const client = {
    getCode,
    getBlock: async () => ({ hash: blockHash, timestamp: 100n }),
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "router" ? router : target,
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
        setupGasUsed: 0n,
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
  "simulates Tricrypto2 and uses the native funding cap=%s",
  async (nativeInput) => {
    const { swap, client, getCode, cap, reversePath } = fixture(
      nativeInput,
      false,
      "curve_tricrypto2"
    );
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      received: swap.outputAmount,
      gasUsed: 200_000n,
      approvalGasUsed: 0n,
      setupGasUsed: 0n,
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
    if (!quote?.success || !quote.walletExecution)
      throw new Error("Missing Tricrypto2 transaction");
    expect(getCode).toHaveBeenCalledWith({ address: tricrypto2 });
    expect(quote.walletExecution.value).toBe(nativeInput ? cap.toString() : "0");
    const decoded = decodeFunctionData({ abi: swapAbi, data: quote.walletExecution.data as Hex });
    expect(decoded.args?.[5][0]).toMatchObject({ venue: 40, path: reversePath.toLowerCase() });
  }
);

it("simulates the verified 3pool swap with the capped USDC approval", async () => {
  const { swap, client, getCode, cap, reversePath } = fixture(false, false, "curve_threepool");
  vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
    received: swap.outputAmount,
    gasUsed: 200_000n,
    approvalGasUsed: 0n,
    setupGasUsed: 0n,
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
  if (!quote?.success || !quote.walletExecution) throw new Error("Missing 3pool transaction");
  expect(getCode).toHaveBeenCalledWith({ address: threepool });
  expect(quote.walletExecution.value).toBe("0");
  expect(quote.walletExecution.approval).toEqual({ token: usdc, spender: executor });
  const decoded = decodeFunctionData({ abi: swapAbi, data: quote.walletExecution.data as Hex });
  expect(decoded.args?.slice(0, 4)).toEqual([usdc, usdt, swap.outputAmount, cap]);
  expect(decoded.args?.[5][0]).toMatchObject({ venue: 41, path: reversePath.toLowerCase() });
});

it("rejects a 3pool path with an index that selects the wrong input token", async () => {
  const { swap, client } = fixture(false, false, "curve_threepool", "0002");
  const [quote] = await fetchStrictExactOutput(
    "https://flashprofits.example",
    swap,
    undefined,
    client
  );
  expect(quote?.success).toBe(false);
  expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
});

const legacyLiquiditySamples = {
  stableMint: {
    venue: "curve_threepool_mint",
    id: 42,
    input: usdc,
    output: "0x6c3F90f043a72FA612cbac8115EE7e52BDe6E490",
    index: "01",
    amount: 1_000_000_000n,
    outputAmount: 961_816_938_437_265_776_419n,
    validationVenue: "curve_threepool",
  },
  stableBurn: {
    venue: "curve_threepool_burn",
    id: 43,
    input: "0x6c3F90f043a72FA612cbac8115EE7e52BDe6E490",
    output: usdt,
    index: "02",
    amount: 961_525_928_497_386_362_181n,
    outputAmount: 1_000_000_000n,
    validationVenue: "curve_threepool",
  },
  cryptoMint: {
    venue: "curve_tricrypto2_mint",
    id: 44,
    input: usdt,
    output: "0xc4AD29ba4B3c580e6D59105FFf484999997675Ff",
    index: "00",
    amount: 1_000_000_000n,
    outputAmount: 727_797_963_634_548_123n,
    validationVenue: "curve_tricrypto2",
  },
  cryptoBurn: {
    venue: "curve_tricrypto2_burn",
    id: 45,
    input: "0xc4AD29ba4B3c580e6D59105FFf484999997675Ff",
    output: usdt,
    index: "00",
    amount: 1_000_000_000_000_000_000n,
    outputAmount: 1_373_095_811n,
    validationVenue: "curve_tricrypto2",
  },
} as const;

it.each([
  { sample: legacyLiquiditySamples.stableMint, pool: threepool, succeeds: true },
  { sample: legacyLiquiditySamples.stableBurn, pool: threepool, succeeds: true },
  { sample: legacyLiquiditySamples.stableBurn, pool: tricrypto2, succeeds: false },
  { sample: legacyLiquiditySamples.cryptoMint, pool: tricrypto2, succeeds: true },
  { sample: legacyLiquiditySamples.cryptoBurn, pool: tricrypto2, succeeds: true },
  { sample: legacyLiquiditySamples.cryptoBurn, pool: threepool, succeeds: false },
])("binds $sample.venue at $pool to its pool and LP token", async ({ sample, pool, succeeds }) => {
  const { venue, id, input, output, index, amount, outputAmount, validationVenue } = sample;
  const cap = (amount * 10_050n + 9_999n) / 10_000n;
  const { client, swap: nativeSwap } = fixture(false, false, validationVenue);
  const swap = { ...nativeSwap, inputToken: input, outputToken: output, outputAmount };
  const reversePath = `${output}${pool.slice(2)}${index}03${amount.toString(16).padStart(64, "0")}${input.slice(2)}`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        blockNumber: 26_594_113,
        blockHash,
        route: {
          inputAmount: amount.toString(),
          outputAmount: outputAmount.toString(),
          maxInputAmount: cap.toString(),
          branches: [
            {
              venue,
              reversePath,
              tokens: [input, output],
              pools: [pool],
              inputAmount: amount.toString(),
              outputAmount: outputAmount.toString(),
            },
          ],
        },
      })
    )
  );
  vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
    received: outputAmount,
    gasUsed: 200_000n,
    approvalGasUsed: 0n,
    setupGasUsed: 0n,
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
  expect(quote?.success).toBe(succeeds);
  if (!succeeds) {
    expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
    return;
  }
  if (!quote?.success || !quote.walletExecution)
    throw new Error("Missing legacy Curve liquidity execution.");
  const decoded = decodeFunctionData({ abi: swapAbi, data: quote.walletExecution.data as Hex });
  expect(decoded.args?.slice(0, 4)).toEqual([input, output, outputAmount, cap]);
  expect(decoded.args?.[5][0]).toMatchObject({
    venue: id,
    path: reversePath.toLowerCase(),
  });
});

it.each([
  {
    venue: "fx_base_deposit",
    id: 49,
    pool: fxBase,
    input: fxUsd,
    output: fxBase,
    amount: 11357100876833864110n,
    receive: 11222778043015857001n,
    validPath: true,
    validRuntime: true,
  },
  {
    venue: "fx_base_deposit",
    id: 49,
    pool: fxBase,
    input: fxUsd,
    output: fxBase,
    amount: 11357100876833864110n,
    receive: 11222778043015857001n,
    validPath: true,
    validRuntime: false,
  },
  {
    venue: "fx_base_deposit",
    id: 49,
    pool: fxBase,
    input: fxBase,
    output: fxUsd,
    amount: 11222778043015857001n,
    receive: 11357100876833864110n,
    validPath: false,
    validRuntime: true,
  },
  {
    venue: "ekubo_v3",
    id: 50,
    pool: ekuboCore,
    input: zeroAddress,
    output: usdc,
    amount: 66544085060362108n,
    receive: 100000000n,
    validPath: true,
    validRuntime: true,
  },
  {
    venue: "ekubo_v3",
    id: 50,
    pool: ekuboCore,
    input: usdc,
    output: zeroAddress,
    amount: 15050633n,
    receive: 10000000000000000n,
    validPath: true,
    validRuntime: true,
  },
  {
    venue: "ekubo_v3",
    id: 50,
    pool: ekuboCore,
    input: zeroAddress,
    output: usdc,
    amount: 66544085060362108n,
    receive: 100000000n,
    validPath: false,
    validRuntime: true,
  },
] as const)(
  "binds $venue path $input to $output and requires the verified runtime, path=$validPath runtime=$validRuntime",
  async ({ venue, id, pool, input, output, amount, receive, validPath, validRuntime }) => {
    const target = venue === "ekubo_v3" ? ekuboRouter : fxBase;
    const { client, swap: defaults } = fixture(false, false, "monolith_psm", undefined, target);
    vi.stubEnv(
      "FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES",
      JSON.stringify({ [target]: keccak256("0x62"), [fxBaseImplementation]: keccak256("0x62") })
    );
    const implementationWord = `0x${fxBaseImplementation.slice(2).padStart(64, "0")}`;
    const getStorageAt = vi.fn(async ({ blockNumber }: { blockNumber?: bigint }) =>
      blockNumber || validRuntime ? implementationWord : `0x${"00".repeat(32)}`
    );
    const verifiedClient = Object.assign(client, {
      getStorageAt,
      getCode: vi.fn(async ({ address }: { address: Address }) =>
        address.toLowerCase() === executor ? "0x61" : "0x62"
      ),
    });
    const parameters =
      venue === "fx_base_deposit"
        ? `${fxBase.slice(2)}00`
        : validPath
          ? ekuboEthConfig
          : `01${ekuboEthConfig.slice(2)}`;
    const path = `${output}${parameters}${input.slice(2)}`;
    const cap = (amount * 10_050n + 9_999n) / 10_000n;
    const swap: typeof defaults = {
      ...defaults,
      inputToken: input === zeroAddress ? native : input,
      outputToken: output === zeroAddress ? native : output,
      outputAmount: receive,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          blockNumber: 26594113,
          blockHash,
          route: {
            inputAmount: amount.toString(),
            outputAmount: receive.toString(),
            maxInputAmount: cap.toString(),
            branches: [
              {
                venue,
                reversePath: path,
                pools: [pool],
                tokens: [input, output],
                inputAmount: amount.toString(),
                outputAmount: receive.toString(),
              },
            ],
          },
        })
      )
    );
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      received: receive,
      gasUsed: 220_000n,
      approvalGasUsed: 0n,
      setupGasUsed: 0n,
      gas: 240_000n,
      gasPrice: 100n,
      effects: zeroAddress,
    });
    const [quote] = await fetchStrictExactOutput(
      "https://flashprofits.example",
      swap,
      undefined,
      verifiedClient
    );
    expect(quote?.success).toBe(validPath);
    if (!validPath || !validRuntime) {
      expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
      if (quote?.success) expect(quote.walletExecution).toBeUndefined();
      return;
    }
    if (!quote?.success || !quote.walletExecution)
      throw new Error("Missing verified exact-output execution.");
    const decoded = decodeFunctionData({ abi: swapAbi, data: quote.walletExecution.data as Hex });
    expect(decoded.args?.slice(0, 4)).toEqual([input, output, receive, cap]);
    expect(decoded.args?.[5][0]).toEqual({ venue: id, path: path.toLowerCase(), output: receive });
    expect(quote.walletExecution.value).toBe(input === zeroAddress ? cap.toString() : "0");
    if (venue === "fx_base_deposit") expect(getStorageAt).toHaveBeenCalledTimes(2);
  }
);

const fixedMarkets = [
  { venue: "monolith_psm", id: 46, pool: monolithPsm, first: usds, second: swanUsd },
  { venue: "sky_lite_psm", id: 47, pool: skyLitePsm, first: dai, second: usdc },
  { venue: "curve_fx_save_llamma", id: 48, pool: fxSaveLlamma, first: crvUsd, second: fxSave },
] as const;
it.each(
  fixedMarkets.flatMap(
    (market) =>
      [
        {
          market,
          input: market.first,
          output: market.second,
          direction: "00",
          pool: market.pool,
          succeeds: true,
        },
        {
          market,
          input: market.second,
          output: market.first,
          direction: "01",
          pool: market.pool,
          succeeds: true,
        },
        {
          market,
          input: market.second,
          output: market.first,
          direction: "00",
          pool: market.pool,
          succeeds: false,
        },
        {
          market,
          input: market.first,
          output: market.second,
          direction: "00",
          pool: tricrypto2,
          succeeds: false,
        },
        {
          market,
          input: usdt,
          output: market.second,
          direction: "00",
          pool: market.pool,
          succeeds: false,
        },
      ] as const
  )
)(
  "verifies $market.venue path direction $direction and input $input",
  async ({ market, direction, pool, succeeds, input, output }) => {
    const {
      client,
      getCode,
      swap: nativeSwap,
    } = fixture(false, false, "monolith_psm", undefined, market.pool);
    const amount = 1000n * 10n ** 18n;
    const outputAmount = amount - 1n;
    const cap = (amount * 10_050n + 9_999n) / 10_000n;
    const swap = { ...nativeSwap, inputToken: input, outputToken: output, outputAmount };
    const reversePath = `${output}${pool.slice(2)}${direction}${input.slice(2)}`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          blockNumber: 26_594_113,
          blockHash,
          route: {
            inputAmount: amount.toString(),
            outputAmount: outputAmount.toString(),
            maxInputAmount: cap.toString(),
            branches: [
              {
                venue: market.venue,
                reversePath,
                tokens: [input, output],
                pools: [pool],
                inputAmount: amount.toString(),
                outputAmount: outputAmount.toString(),
              },
            ],
          },
        })
      )
    );
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      received: outputAmount,
      gasUsed: 200_000n,
      approvalGasUsed: 0n,
      setupGasUsed: 0n,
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
    expect(quote?.success).toBe(succeeds);
    if (!succeeds) {
      expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
      return;
    }
    expect(getCode).toHaveBeenCalledWith({ address: market.pool });
    if (!quote?.success || !quote.walletExecution)
      throw new Error("Missing fixed-pool wallet execution.");
    const decoded = decodeFunctionData({ abi: swapAbi, data: quote.walletExecution.data as Hex });
    expect(decoded.args?.slice(0, 4)).toEqual([input, output, outputAmount, cap]);
    expect(decoded.args?.[5][0]).toEqual({
      venue: market.id,
      path: reversePath.toLowerCase(),
      output: outputAmount,
    });
  }
);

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
      setupGasUsed: 0n,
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

it.each([true, false])(
  "validates mixed route intermediates and runtime bindings=%s",
  async (valid) => {
    const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    const usdt = "0xdac17f958d2ee523a2206206994597c13d831ec7";
    const weth = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
    const wsteth = "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0";
    const fluid = "0x0b1a513ee24972daef112bc777a5610d4325c9e7";
    const v3Pools = [
      "0x3416cf6c708da44db2624d63ea0aaef7113527c6",
      "0x11b815efb8f581194ae79006d24e0d814b7697f6",
    ];
    const nativeAmount = "12505208627915000000";
    const input = 18_820_273_473n;
    const cap = (input * 10_050n + 9_999n) / 10_000n;
    const output = 10_000_000_000_000_000_000n;
    const swap: Extract<SwapParams, { mode: "targetOut" }> = {
      chainId: 1,
      mode: "targetOut",
      inputToken: usdc,
      outputToken: wsteth,
      outputAmount: output,
      swapperAccount: wallet,
      slippageBps: 50,
    };
    const legs = [
      {
        venue: "uniswap_v3",
        id: 0,
        reversePath: `${weth}0001f4${usdt.slice(2)}000064${usdc.slice(2)}`,
        tokens: [usdc, usdt, weth],
        pools: v3Pools,
        inputAmount: input.toString(),
        outputAmount: nativeAmount,
      },
      {
        venue: "wrapped_ether",
        id: 14,
        reversePath: `${zeroAddress}${weth.slice(2)}00${weth.slice(2)}`,
        tokens: [weth, zeroAddress],
        pools: [weth],
        inputAmount: nativeAmount,
        outputAmount: nativeAmount,
      },
      {
        venue: "fluid",
        id: 7,
        reversePath: `${wsteth}${fluid.slice(2)}00${zeroAddress.slice(2)}`,
        tokens: [zeroAddress, wsteth],
        pools: [fluid],
        inputAmount: valid ? nativeAmount : (BigInt(nativeAmount) - 1n).toString(),
        outputAmount: output.toString(),
      },
    ];
    const encode = (value: number | bigint, digits: number) =>
      value.toString(16).padStart(digits, "0");
    const envelope =
      wsteth +
      "03" +
      legs
        .map((leg) => {
          const bytes = leg.reversePath.slice(2);
          return (
            encode(leg.id, 2) +
            encode(bytes.length / 2, 2) +
            encode(BigInt(leg.outputAmount), 64) +
            bytes
          );
        })
        .join("") +
      usdc.slice(2);
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ADDRESS", executor);
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", keccak256("0x61"));
    vi.stubEnv(
      "FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES",
      JSON.stringify({
        [router.toLowerCase()]: keccak256("0x62"),
        [weth]: keccak256("0x62"),
        [fluid]: keccak256("0x62"),
      })
    );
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
                venue: "sequence",
                reversePath: envelope,
                tokens: [usdc, usdt, weth, zeroAddress, wsteth],
                pools: [...v3Pools, weth, fluid],
                inputAmount: input.toString(),
                outputAmount: output.toString(),
                segments: legs,
              },
            ],
          },
        })
      )
    );
    const targets: Record<number, Address> = { 0: router, 14: weth, 7: fluid };
    const readContract = vi.fn(
      async ({ functionName, args }: { functionName: string; args?: [number] }) =>
        functionName === "router" ? router : targets[args?.[0] ?? -1]
    );
    const client = {
      readContract,
      getCode: async ({ address }: { address: Address }) =>
        address === executor ? "0x61" : "0x62",
      getBlock: async () => ({ hash: blockHash, timestamp: 100n }),
    } as unknown as PublicClient;
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      received: output,
      gasUsed: 500_000n,
      approvalGasUsed: 0n,
      setupGasUsed: 0n,
      gas: 600_000n,
      gasPrice: 100n,
      effects: zeroAddress,
    });

    const [quote] = await fetchStrictExactOutput(
      "https://flashprofits.example",
      swap,
      undefined,
      client
    );
    expect(quote?.success).toBe(valid);
    if (valid) {
      expect(quote).toHaveProperty("walletExecution");
      expect(
        readContract.mock.calls.filter(([args]) => args.functionName === "executionTarget")
      ).toHaveLength(3);
      expect(simulateFlashprofitsTrade).toHaveBeenCalledWith(
        expect.objectContaining({
          approvals: [
            { token: usdc, spender: router.toLowerCase() },
            { token: weth, spender: weth },
          ],
        })
      );
    } else {
      expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
    }
  }
);

it.each([
  { kind: "stable", mint: true, index: "0002", valid: true },
  { kind: "stable", mint: false, index: "0002", valid: true },
  { kind: "stable", mint: true, index: "0202", valid: false },
  { kind: "two_crypto", mint: true, index: "0002", valid: true },
  { kind: "two_crypto", mint: false, index: "0002", valid: true },
  { kind: "two_crypto", mint: false, index: "0003", valid: false },
  { kind: "tri_crypto_weth", mint: true, index: "0003", valid: true },
  { kind: "tri_crypto_weth", mint: false, index: "0003", valid: true },
  { kind: "tri_crypto", mint: true, index: "0003", valid: true },
  { kind: "tri_crypto", mint: false, index: "0003", valid: true },
  { kind: "tri_crypto", mint: true, index: "0002", valid: false },
])("validates Curve NG liquidity paths for %j", async ({ kind, mint, index, valid }) => {
  const pool = "0x4f493B7dE8aAC7d55F71853688b1F7C8F0243C85";
  const inputToken = mint ? usdc : pool;
  const outputToken = mint ? pool : usdc;
  const input = mint ? 1_000_000_000n : 999_999_999_272_230_421_158n;
  const output = mint ? 980_833_469_452_350_824_673n : 1_019_520_436n;
  const swap: Extract<SwapParams, { mode: "targetOut" }> = {
    chainId: 1,
    mode: "targetOut",
    inputToken,
    outputToken,
    outputAmount: output,
    swapperAccount: wallet,
    slippageBps: 0,
  };
  const hint = input.toString(16).padStart(64, "0");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        blockNumber: 26594113,
        blockHash,
        route: {
          inputAmount: input.toString(),
          outputAmount: output.toString(),
          maxInputAmount: input.toString(),
          branches: [
            {
              venue: `curve_${kind}_ng_${mint ? "mint" : "burn"}`,
              reversePath: `${outputToken}${pool.slice(2)}${index}${hint}${inputToken.slice(2)}`,
              tokens: [inputToken, outputToken],
              pools: [pool],
              inputAmount: input.toString(),
              outputAmount: output.toString(),
            },
          ],
        },
      })
    )
  );
  const [quote] = await fetchStrictExactOutput("https://flashprofits.example", swap);
  expect(quote?.success).toBe(valid);
});

it.each([
  ["pendle_sy_to_lp", "0x58bda475", true],
  ["pendle_pt_to_lp", "0x4e390267", true],
  ["pendle_lp_to_sy", "0xd13b4fdc", true],
  ["pendle_lp_to_pt", "0x6b77ac9e", true],
  ["pendle_lp_to_sy", "0xd13b4fdc", false],
] as const)(
  "checks the Pendle liquidity facet for %s, selector %s, match %s",
  async (venue, selector, matching) => {
    const pendleRouter = "0x888888888889758f76e7103c6cbf23abbf58f946";
    const staticRouter = "0x263833d47ea3fa4a30f269323aba6a107f9eb14c";
    const market = "0x286bb984c3d96d010a6c77bebf1bb53c2a7edf43";
    const facet = "0x664aafe2bd40e581aa4f8c5a594c9ee168b92d4f";
    const sy = "0xb011e0f8f0bb142fe27d984bb6be997782260b1e";
    const pt = "0x33b18ef9e83c2339df924ee367177fa8fe1476f1";
    const yt = "0x1c8a579700dfe72f5bd7e02a87f93f3947a5ce73";
    const mint = venue.endsWith("_to_lp");
    const coin = venue === "pendle_sy_to_lp" || venue === "pendle_lp_to_sy" ? sy : pt;
    const inputToken = mint ? coin : market;
    const outputToken = mint ? market : coin;
    const quotedInput = 10n ** 18n;
    const outputAmount = 10n ** 17n;
    const swap: Extract<SwapParams, { mode: "targetOut" }> = {
      mode: "targetOut",
      chainId: 1,
      inputToken,
      outputToken,
      outputAmount,
      swapperAccount: wallet,
      slippageBps: 0,
    };
    const runtimes = Object.fromEntries(
      [pendleRouter, staticRouter, market, facet, yt].map((address) => [address, keccak256("0x62")])
    );
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ADDRESS", executor);
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_CODE_HASH", keccak256("0x61"));
    vi.stubEnv("FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES", JSON.stringify(runtimes));
    const hint = quotedInput.toString(16).padStart(64, "0");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          blockNumber: 26594113,
          blockHash,
          route: {
            inputAmount: quotedInput.toString(),
            outputAmount: outputAmount.toString(),
            maxInputAmount: quotedInput.toString(),
            branches: [
              {
                venue,
                inputAmount: quotedInput.toString(),
                outputAmount: outputAmount.toString(),
                reversePath: `${outputToken}${market.slice(2)}0001${hint}${inputToken.slice(2)}`,
                tokens: [inputToken, outputToken],
                pools: [market],
              },
            ],
          },
        })
      )
    );
    const readContract = vi.fn(
      async ({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) => {
        if (functionName === "router") return router;
        if (functionName === "executionTarget") return pendleRouter;
        if (functionName === "readTokens") return [sy, pt, yt];
        if (functionName === "selectorToFacet") return blockNumber || matching ? facet : sy;
        throw new Error("Unexpected contract call");
      }
    );
    const getCode = vi.fn(async ({ address }: { address: Address }) =>
      address === executor ? "0x61" : "0x62"
    );
    const client = {
      readContract,
      getCode,
      getBlock: async () => ({ hash: blockHash, timestamp: 100n }),
    } as unknown as PublicClient;
    vi.mocked(simulateFlashprofitsTrade).mockResolvedValue({
      received: outputAmount,
      gasUsed: 500_000n,
      approvalGasUsed: 0n,
      setupGasUsed: 0n,
      gas: 600_000n,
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
    for (const blockNumber of [26594113n, undefined]) {
      expect(readContract).toHaveBeenCalledWith(
        expect.objectContaining({
          address: expect.stringMatching(/^0x888888888889758f76e7103c6cbf23abbf58f946$/i),
          functionName: "selectorToFacet",
          args: [selector],
          ...(blockNumber === undefined ? {} : { blockNumber }),
        })
      );
    }
    if (matching) {
      expect(quote).toHaveProperty("walletExecution");
      for (const address of [market, facet, yt]) expect(getCode).toHaveBeenCalledWith({ address });
      expect(simulateFlashprofitsTrade).toHaveBeenCalledWith(
        expect.objectContaining({
          approvals: [{ token: inputToken, spender: pendleRouter }],
        })
      );
    } else {
      expect(quote).not.toHaveProperty("walletExecution");
      expect(simulateFlashprofitsTrade).not.toHaveBeenCalled();
    }
  }
);
