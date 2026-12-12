import { isNativeToken, type SwapParams } from "@spandex/core";
import {
  encodeFunctionData,
  keccak256,
  maxUint256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { z } from "zod";
import { simulateFlashprofitsTrade } from "./flashprofits-simulation.js";
import type { FlashprofitsFailure, FlashprofitsPrice } from "./flashprofits.js";
import { logger } from "./logger.js";
import { recordFlashprofitsRequest } from "./metrics.js";

const provider = "Flashprofits Electric";
const router = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const threepool: Address = "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7";
const threepoolLp: Address = "0x6c3F90f043a72FA612cbac8115EE7e52BDe6E490";
const dai: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const usdc: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const threepoolCoins = [dai, usdc, "0xdAC17F958D2ee523a2206206994597C13D831ec7"] as const;
const tricrypto2: Address = "0xD51a44d3FaE010294C616388b506AcdA1bfAAE46";
const tricrypto2Lp: Address = "0xc4AD29ba4B3c580e6D59105FFf484999997675Ff";
const tricrypto2Coins = [
  "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
  "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
] as const;
const skyLitePsm: Address = "0xf6e72Db5454dd049d0788e411b06CfAF16853042";
const fxSaveLlamma: Address = "0x9D529D110C1339e9216C8781d56006440930F99b";
const crvUsd: Address = "0xf939E0A03FB07F59A73314E73794Be0E57ac1b4E";
const fxSave: Address = "0x7743e50F534a7f9F1791DdE7dCD89F7783Eefc39";
const monolithPsm: Address = "0x4ed5c72816aBc1b67ac31DdAbE31cff4a8c56a15";
const usds: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
const swanUsd: Address = "0x9BF2B2F57A2968A0E81546Ed50cBbbb7C9d6e05E";
const pendleLiquidityRouter: Address = "0x888888888889758F76e7103c6CbF23ABbF58F946";
const pendleLiquidityRouterAbi = parseAbi([
  "function selectorToFacet(bytes4 selector) view returns (address)",
]);
const pendleMarketAbi = parseAbi([
  "function readTokens() view returns (address sy, address pt, address yt)",
]);
export const settlementAbi = parseAbi([
  "struct Branch { uint8 venue; bytes path; uint256 output; }",
  "function swap(address inputToken, address outputToken, uint256 exactOutput, uint256 maxInput, uint256 deadline, Branch[] branches) payable returns (uint256 spent)",
  "function router() view returns (address)",
  "function executionTarget(uint8 venue, bytes path) view returns (address)",
]);
const address = z.custom<Address>(
  (value) => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value)
);
const hash = z.custom<Hex>((value) => typeof value === "string" && /^0x[0-9a-f]{64}$/i.test(value));
const raw = z
  .string()
  .regex(/^[1-9]\d{0,77}$/)
  .transform(BigInt)
  .refine((value) => value <= maxUint256);
const venues = {
  uniswap_v3: { id: 0, label: "Uniswap V3", encoding: "v3" },
  uniswap_v2: { id: 1, label: "Uniswap V2", encoding: "v2" },
  sushi_v2: { id: 2, label: "SushiSwap V2", encoding: "v2" },
  shiba_swap: { id: 3, label: "ShibaSwap", encoding: "v2" },
  crypto_com: { id: 4, label: "Crypto.com DeFi Swap", encoding: "v2" },
  pancake_v3: { id: 5, label: "PancakeSwap V3", encoding: "v3" },
  sushi_v3: { id: 6, label: "SushiSwap V3", encoding: "v3" },
  fluid: { id: 7, label: "Fluid", encoding: "pool" },
  maverick_v2: { id: 8, label: "Maverick V2", encoding: "pool" },
  uniswap_v4: { id: 9, label: "Uniswap V4", encoding: "v4" },
  vault_mint: { id: 10, label: "ERC-4626 mint", encoding: "pool" },
  vault_withdraw: { id: 11, label: "ERC-4626 withdraw", encoding: "pool" },
  wrapped_ether: { id: 14, label: "Wrapped Ether", encoding: "pool" },
  curve_threepool: { id: 41, label: "Curve 3pool", encoding: "inverseHint" },
  curve_threepool_mint: { id: 42, label: "Curve 3pool mint", encoding: "inverseHint" },
  curve_threepool_burn: { id: 43, label: "Curve 3pool burn", encoding: "inverseHint" },
  curve_tricrypto2: { id: 40, label: "Curve Tricrypto2", encoding: "inverseHint" },
  curve_tricrypto2_mint: { id: 44, label: "Curve Tricrypto2 mint", encoding: "inverseHint" },
  curve_tricrypto2_burn: { id: 45, label: "Curve Tricrypto2 burn", encoding: "inverseHint" },
  curve_stable_ng: { id: 16, label: "Curve StableSwap NG", encoding: "inverseHint" },
  curve_tri_crypto_ng: { id: 19, label: "Curve Tricrypto NG", encoding: "inverseHint" },
  curve_tri_crypto_weth_ng: { id: 18, label: "Curve Tricrypto NG WETH", encoding: "inverseHint" },
  curve_two_crypto_ng: { id: 17, label: "Curve TwoCrypto NG", encoding: "inverseHint" },
  uniswap_v1: { id: 15, label: "Uniswap V1", encoding: "pool" },
  aero_slipstream: { id: 13, label: "Aero Slipstream", encoding: "poolPath" },
  pendle_sy_to_yt: { id: 21, label: "Pendle V2 SY to YT", encoding: "pool" },
  pendle_yt_to_sy: { id: 22, label: "Pendle V2 YT to SY", encoding: "inverseHint" },
  pendle_pt_to_yt: { id: 23, label: "Pendle V2 PT to YT", encoding: "inverseHint" },
  pendle_yt_to_pt: { id: 24, label: "Pendle V2 YT to PT", encoding: "inverseHint" },
  pendle_pt_to_sy: { id: 20, label: "Pendle V2 PT to SY", encoding: "inverseHint" },
  curve_stable_ng_mint: { id: 26, label: "Curve StableSwap NG mint", encoding: "inverseHint" },
  curve_stable_ng_burn: { id: 27, label: "Curve StableSwap NG burn", encoding: "inverseHint" },
  monolith_psm: { id: 46, label: "Monolith PSM", encoding: "pool" },
  sky_lite_psm: { id: 47, label: "Sky LitePSM", encoding: "pool" },
  curve_fx_save_llamma: { id: 48, label: "Curve fxSAVE lending AMM", encoding: "pool" },
  sequence: { id: 25, label: "Mixed venue", encoding: "sequence" },
  curve_two_crypto_ng_mint: { id: 28, label: "Curve TwoCrypto NG mint", encoding: "inverseHint" },
  curve_two_crypto_ng_burn: { id: 29, label: "Curve TwoCrypto NG burn", encoding: "inverseHint" },
  curve_tri_crypto_weth_ng_mint: {
    id: 30,
    label: "Curve Tricrypto NG WETH mint",
    encoding: "inverseHint",
  },
  curve_tri_crypto_weth_ng_burn: {
    id: 31,
    label: "Curve Tricrypto NG WETH burn",
    encoding: "inverseHint",
  },
  curve_tri_crypto_ng_mint: { id: 32, label: "Curve Tricrypto NG mint", encoding: "inverseHint" },
  curve_tri_crypto_ng_burn: { id: 33, label: "Curve Tricrypto NG burn", encoding: "inverseHint" },
  pendle_sy_to_lp: {
    id: 34,
    label: "Pendle V2 SY to LP",
    encoding: "inverseHint",
    selector: "0x58bda475",
  },
  pendle_pt_to_lp: {
    id: 35,
    label: "Pendle V2 PT to LP",
    encoding: "inverseHint",
    selector: "0x4e390267",
  },
  pendle_lp_to_sy: {
    id: 36,
    label: "Pendle V2 LP to SY",
    encoding: "inverseHint",
    selector: "0xd13b4fdc",
  },
  pendle_lp_to_pt: {
    id: 37,
    label: "Pendle V2 LP to PT",
    encoding: "inverseHint",
    selector: "0x6b77ac9e",
  },
  pendle_sy_to_pt: { id: 12, label: "Pendle V2 SY to PT", encoding: "pool" },
} as const;
const venueSchema = z.enum(
  Object.keys(venues) as [keyof typeof venues, ...(keyof typeof venues)[]]
);
const routerHashes = z.record(address, hash);

const segmentSchema = z.object({
  venue: venueSchema.default("uniswap_v3"),
  reversePath: z.custom<Hex>(
    (value) => typeof value === "string" && /^0x(?:[0-9a-f]{2}){40,1565}$/i.test(value)
  ),
  tokens: z.array(address).min(2).max(7),
  pools: z.array(address).min(1).max(6),
  outputAmount: raw,
  inputAmount: raw,
});
const branchSchema = segmentSchema.extend({
  segments: z.array(segmentSchema).min(2).max(6).optional(),
});
type Segment = z.infer<typeof segmentSchema>;
type Branch = z.infer<typeof branchSchema>;

const schema = z.object({
  blockNumber: z.number().int().positive(),
  blockHash: hash,
  route: z
    .object({
      inputAmount: raw,
      outputAmount: raw,
      maxInputAmount: raw,
      branches: z.array(branchSchema).min(1).max(2),
    })
    .nullable(),
});

function sameAddress(left: Address | undefined, right: Address): boolean {
  return left?.toLowerCase() === right.toLowerCase();
}

function validateLegacyCurveTokens(
  venue: keyof typeof venues,
  pool: Address | undefined,
  i: number,
  j: number,
  input: Address,
  output: Address
): boolean {
  switch (venue) {
    case "curve_threepool":
      return (
        sameAddress(pool, threepool) &&
        sameAddress(threepoolCoins[i], input) &&
        sameAddress(threepoolCoins[j], output)
      );
    case "curve_threepool_mint":
      return sameAddress(pool, threepool) && j === 3 && sameAddress(threepoolCoins[i], input);
    case "curve_threepool_burn":
      return sameAddress(pool, threepool) && j === 3 && sameAddress(threepoolCoins[i], output);
    case "curve_tricrypto2_mint":
      return sameAddress(pool, tricrypto2) && j === 3 && sameAddress(tricrypto2Coins[i], input);
    case "curve_tricrypto2_burn":
      return sameAddress(pool, tricrypto2) && j === 3 && sameAddress(tricrypto2Coins[i], output);
    default:
      return true;
  }
}

const legacyCurveLpTokens: Partial<Record<keyof typeof venues, Address>> = {
  curve_threepool_mint: threepoolLp,
  curve_threepool_burn: threepoolLp,
  curve_tricrypto2_mint: tricrypto2Lp,
  curve_tricrypto2_burn: tricrypto2Lp,
};

const fixedPoolPaths: Partial<Record<keyof typeof venues, readonly [Address, Address, Address]>> = {
  monolith_psm: [monolithPsm, usds, swanUsd],
  sky_lite_psm: [skyLitePsm, dai, usdc],
  curve_fx_save_llamma: [fxSaveLlamma, crvUsd, fxSave],
};

function validSegment(
  { venue, tokens, pools, reversePath, inputAmount: branchInput }: Segment,
  inputToken: Address,
  outputToken: Address
): boolean {
  if (venue === "sequence" || reversePath.length > 442) return false;
  if (
    pools.length !== tokens.length - 1 ||
    !sameAddress(tokens[0], inputToken) ||
    !sameAddress(tokens.at(-1), outputToken)
  )
    return false;

  const allowsNative =
    venue === "uniswap_v4" ||
    venue === "wrapped_ether" ||
    venue === "uniswap_v1" ||
    venue === "fluid" ||
    venue === "curve_tricrypto2";
  if (!allowsNative && tokens.includes(zeroAddress)) return false;
  const { encoding } = venues[venue];
  const path = reversePath.slice(2).toLowerCase();
  if (encoding === "inverseHint") {
    const i = Number.parseInt(path.slice(80, 82), 16);
    const j = Number.parseInt(path.slice(82, 84), 16);
    const coins = venue === "curve_stable_ng" ? 8 : venue === "curve_two_crypto_ng" ? 2 : 3;
    const pool = pools[0];
    const lpMint = venue.startsWith("curve_") && venue.endsWith("_mint");
    const lpBurn = venue.startsWith("curve_") && venue.endsWith("_burn");
    const fixedCoinCount = venue.startsWith("curve_two_crypto_")
      ? 2
      : venue.startsWith("curve_tri_crypto_")
        ? 3
        : undefined;
    const validTricrypto2 =
      venue !== "curve_tricrypto2" ||
      (sameAddress(pool, tricrypto2) &&
        (!sameAddress(inputToken, zeroAddress) || i === 2) &&
        (!sameAddress(outputToken, zeroAddress) || j === 2));
    const shareToken = legacyCurveLpTokens[venue] ?? pool;
    const validLegacyCurve = validateLegacyCurveTokens(venue, pool, i, j, inputToken, outputToken);
    const validLpEndpoints =
      venue === "pendle_sy_to_lp" || venue === "pendle_pt_to_lp"
        ? sameAddress(pool, outputToken)
        : venue === "pendle_lp_to_sy" || venue === "pendle_lp_to_pt"
          ? sameAddress(pool, inputToken)
          : true;
    const validIndices =
      lpMint || lpBurn
        ? i < j &&
          (fixedCoinCount === undefined ? j <= 8 : j === fixedCoinCount) &&
          sameAddress(shareToken, lpMint ? outputToken : inputToken)
        : i < coins &&
          j < coins &&
          i !== j &&
          (!venue.startsWith("pendle_") || (i === 0 && j === 1));
    return (
      pools.length === 1 &&
      path.length === 188 &&
      path.slice(0, 40) === outputToken.slice(2).toLowerCase() &&
      path.slice(40, 80) === pools[0]?.slice(2).toLowerCase() &&
      validIndices &&
      validTricrypto2 &&
      validLegacyCurve &&
      validLpEndpoints &&
      BigInt(`0x${path.slice(84, 148)}`) === branchInput &&
      path.slice(148) === inputToken.slice(2).toLowerCase()
    );
  }

  if (encoding === "pool") {
    const direction = path.slice(80, 82);
    const fixedPool = fixedPoolPaths[venue];
    if (fixedPool) {
      const [expectedPool, first, second] = fixedPool;
      const [input, output] = direction === "00" ? [first, second] : [second, first];
      if (
        !sameAddress(pools[0], expectedPool) ||
        !sameAddress(inputToken, input) ||
        !sameAddress(outputToken, output)
      )
        return false;
    }
    return (
      pools.length === 1 &&
      path.length === 122 &&
      path.slice(0, 40) === outputToken.slice(2).toLowerCase() &&
      path.slice(40, 80) === pools[0]?.slice(2).toLowerCase() &&
      /^(00|01)$/.test(direction) &&
      path.slice(82) === inputToken.slice(2).toLowerCase()
    );
  }

  if (encoding === "v4") {
    return (
      pools.length === 1 &&
      (path.length === 92 ||
        (path.length === 132 &&
          !sameAddress(pools[0], zeroAddress) &&
          path.slice(52, 92) === pools[0]?.slice(2).toLowerCase())) &&
      path.slice(0, 40) === outputToken.slice(2).toLowerCase() &&
      path.slice(-40) === inputToken.slice(2).toLowerCase()
    );
  }

  if (encoding === "poolPath") {
    const reverseTokens = tokens.toReversed();
    const reversePools = pools.toReversed();
    return (
      path.length === 40 + 80 * pools.length &&
      reverseTokens.every(
        (token, index) => path.slice(80 * index, 80 * index + 40) === token.slice(2).toLowerCase()
      ) &&
      reversePools.every(
        (pool, index) =>
          path.slice(80 * index + 40, 80 * index + 80) === pool.slice(2).toLowerCase()
      )
    );
  }

  const step = encoding === "v3" ? 46 : 40;
  return (
    path.length === 40 + step * pools.length &&
    tokens
      .toReversed()
      .every(
        (token, index) =>
          path.slice(step * index, 40 + step * index) === token.slice(2).toLowerCase()
      )
  );
}

function sequencePart(value: number, digits: number): string {
  return value.toString(16).padStart(digits, "0");
}

function validBranch(branch: Branch, input: Address, output: Address): boolean {
  if (branch.venue !== "sequence") {
    return !branch.segments && validSegment(branch, input, output);
  }
  const legs = branch.segments;
  if (!legs) return false;
  let token = input;
  let amount = branch.inputAmount;
  let envelope = output.slice(2).toLowerCase() + sequencePart(legs.length, 2);
  const tokens = [input.toLowerCase()];
  const pools: string[] = [];
  for (const leg of legs) {
    const next = leg.tokens.at(-1);
    if (!next || amount !== leg.inputAmount || !validSegment(leg, token, next)) return false;
    const encoded = leg.reversePath.slice(2).toLowerCase();
    envelope += sequencePart(venues[leg.venue].id, 2) + sequencePart(encoded.length / 2, 2);
    envelope += leg.outputAmount.toString(16).padStart(64, "0") + encoded;
    tokens.push(...leg.tokens.slice(1).map((value) => value.toLowerCase()));
    pools.push(...leg.pools.map((value) => value.toLowerCase()));
    token = next;
    amount = leg.outputAmount;
  }
  envelope += input.slice(2).toLowerCase();
  return (
    sameAddress(token, output) &&
    amount === branch.outputAmount &&
    envelope === branch.reversePath.slice(2).toLowerCase() &&
    tokens.length === new Set(tokens).size &&
    branch.tokens.length === tokens.length &&
    branch.tokens.every((value, index) => value.toLowerCase() === tokens[index]) &&
    branch.pools.length === pools.length &&
    branch.pools.every((value, index) => value.toLowerCase() === pools[index])
  );
}

const approvalSchema = z.object({ token: address, spender: address });
const displaySegmentSchema = z.object({
  venue: z.string().min(1).max(90),
  tokens: z.array(address).min(2).max(7),
  pools: z.array(address).min(1).max(6),
  inputAmount: raw,
});
const handoffRoute = z.object({
  inputAmount: raw,
  outputAmount: raw,
  maxInputAmount: raw,
  branches: z
    .array(
      displaySegmentSchema.extend({
        segments: z.array(displaySegmentSchema).min(2).max(6).optional(),
      })
    )
    .min(1)
    .max(2),
  execution: z
    .object({
      account: address,
      to: address,
      data: z.custom<Hex>(
        (value) => typeof value === "string" && /^0x(?:[0-9a-f]{2}){4,8192}$/i.test(value)
      ),
      value: z.union([z.literal("0").transform(() => 0n), raw]),
      expiresAt: z.number().int().positive(),
      approval: approvalSchema.nullable(),
      simulationApprovals: z.array(approvalSchema).max(12),
    })
    .nullable(),
});
const handoffSchema = z.object({
  executionVersion: z.literal(1),
  blockNumber: z.number().int().positive(),
  blockHash: hash,
  route: handoffRoute.nullable(),
  fallback: handoffRoute.optional(),
});

async function consumeExecution(
  { route, blockHash, blockNumber }: z.infer<typeof handoffSchema>,
  swap: Extract<SwapParams, { mode: "targetOut" }>,
  client?: PublicClient,
  signal?: AbortSignal
): Promise<FlashprofitsPrice> {
  if (!route) throw new Error("No native Exact Output route is available.");
  const { inputAmount, outputAmount, maxInputAmount, execution } = route;
  const cap = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
  if (outputAmount !== swap.outputAmount || maxInputAmount !== cap)
    throw new Error("Flashprofits returned inconsistent Exact Output terms.");
  const display = (token: Address): Address =>
    token === zeroAddress ? "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" : token;
  const legs = route.branches.flatMap((branch) => branch.segments ?? [branch]);
  const assets = [...new Set(legs.flatMap(({ tokens }) => tokens.map(display)))];
  const quote: FlashprofitsPrice = {
    success: true,
    provider,
    inputAmount,
    outputAmount,
    maxInputAmount,
    route: {
      nodes: assets.map((address) => ({ address })),
      edges: legs.flatMap((leg) =>
        leg.pools.map((address, index) => {
          const source = leg.tokens[index];
          const target = leg.tokens[index + 1];
          if (!source || !target) throw new Error("Flashprofits returned an incomplete path.");
          return {
            source: display(source),
            target: display(target),
            address,
            key: leg.venue,
            value: Number(leg.inputAmount),
          };
        })
      ),
    },
  };
  const executor = address.safeParse(process.env.FLASHPROFITS_EXACT_OUTPUT_ADDRESS);
  const expectedCode = hash.safeParse(process.env.FLASHPROFITS_EXACT_OUTPUT_CODE_HASH);
  if (!client || !execution || !executor.success || !expectedCode.success) return quote;
  try {
    const { account, to, data, value, expiresAt, approval, simulationApprovals } = execution;
    const native = isNativeToken(swap.inputToken);
    if (
      !sameAddress(account, swap.swapperAccount) ||
      !sameAddress(to, executor.data) ||
      value !== (native ? cap : 0n) ||
      (native
        ? approval !== null
        : !sameAddress(approval?.token, swap.inputToken) || !sameAddress(approval?.spender, to))
    ) {
      throw new Error("Flashprofits returned an execution plan for different wallet terms.");
    }
    const [pinned, latest, code] = await Promise.all([
      client.getBlock({ blockNumber: BigInt(blockNumber) }),
      client.getBlock(),
      client.getCode({ address: to }),
    ]);
    if (
      !sameAddress(pinned.hash ?? undefined, blockHash) ||
      BigInt(expiresAt) <= latest.timestamp ||
      !code ||
      keccak256(code).toLowerCase() !== expectedCode.data.toLowerCase()
    ) {
      throw new Error("Exact Output runtime, deadline, or pinned block could not be verified.");
    }
    signal?.throwIfAborted();
    const tx = { to, data, value, approval };
    const simulation = await simulateFlashprofitsTrade({
      client,
      swap,
      tx,
      inputAmount: cap,
      outputAmount,
      nativeExecutionCost: 0n,
      assets,
      strictOutput: true,
      approvals: simulationApprovals,
    });
    return {
      ...quote,
      walletSimulation: {
        gasUsed: simulation.gasUsed,
        approvalGasUsed: simulation.approvalGasUsed,
        outputAmount: simulation.received,
      },
      walletExecution: {
        ...tx,
        value: value.toString(),
        wallet_simulation: {
          effects: simulation.effects,
          gas: simulation.gas.toString(),
          gas_price: simulation.gasPrice.toString(),
        },
      },
    };
  } catch (error) {
    logger.debug({ error }, "Flashprofits Exact Output wallet simulation failed");
    return quote;
  }
}

export async function fetchStrictExactOutput(
  baseUrl: string,
  swap: Extract<SwapParams, { mode: "targetOut" }>,
  signal?: AbortSignal,
  client?: PublicClient,
  maxHops?: number
): Promise<(FlashprofitsPrice | FlashprofitsFailure)[]> {
  try {
    const url = new URL("/api/v2/exact-output", baseUrl);
    url.searchParams.set("inputToken", swap.inputToken);
    url.searchParams.set("outputToken", swap.outputToken);
    url.searchParams.set("outputAmount", String(swap.outputAmount));
    url.searchParams.set("slippageBps", String(swap.slippageBps));
    url.searchParams.set("executionVersion", "1");
    if (client) url.searchParams.set("account", swap.swapperAccount);
    if (maxHops !== undefined) url.searchParams.set("maxHops", String(maxHops));
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal,
    });
    recordFlashprofitsRequest(response.status);
    if (!response.ok)
      throw new Error(`Flashprofits Exact Output request failed with status ${response.status}`);
    const payload: unknown = await response.json();
    if (payload && typeof payload === "object" && "executionVersion" in payload) {
      const handoff = handoffSchema.parse(payload);
      const quote = await consumeExecution(handoff, swap, client, signal);
      if (client && !quote.walletExecution && handoff.fallback && !signal?.aborted) {
        const alternate = await consumeExecution(
          { ...handoff, route: handoff.fallback },
          swap,
          client,
          signal
        );
        if (alternate.walletExecution) return [alternate];
      }
      return [quote];
    }
    const { route, blockHash, blockNumber } = schema.parse(payload);
    if (!route) throw new Error("No native Exact Output route is available.");
    const { inputAmount, outputAmount, maxInputAmount, branches } = route;
    const nativeInput = isNativeToken(swap.inputToken);
    const inputToken = nativeInput ? zeroAddress : swap.inputToken;
    const outputToken = isNativeToken(swap.outputToken) ? zeroAddress : swap.outputToken;
    const displayToken = (token: Address): Address =>
      token === zeroAddress ? "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" : token;
    const expectedCap = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
    const segments = branches.flatMap((branch) => branch.segments ?? [branch]);
    const liquidityKeys = segments.flatMap((segment) => {
      if (segment.venue !== "uniswap_v4") return segment.pools.map((pool) => pool.toLowerCase());
      const currencies = segment.tokens.map((token) => token.toLowerCase()).sort();
      const parameters = segment.reversePath.slice(42, -40).toLowerCase();
      return [`uniswap_v4:${currencies.join(":")}:${parameters}`];
    });
    const validPaths = branches.every((branch) => validBranch(branch, inputToken, outputToken));
    if (
      outputAmount !== swap.outputAmount ||
      expectedCap !== maxInputAmount ||
      branches.reduce((sum, branch) => sum + branch.outputAmount, 0n) !== outputAmount ||
      branches.reduce((sum, branch) => sum + branch.inputAmount, 0n) !== inputAmount ||
      liquidityKeys.length !== new Set(liquidityKeys).size ||
      !validPaths
    )
      throw new Error("Flashprofits returned inconsistent Exact Output terms.");

    const tokens = [...new Set(branches.flatMap((branch) => branch.tokens))];
    const quote: FlashprofitsPrice = {
      success: true,
      provider,
      inputAmount,
      outputAmount,
      maxInputAmount,
      route: {
        nodes: tokens.map((token) => ({ address: displayToken(token) })),
        edges: segments.flatMap((branch) =>
          branch.pools.map((pool, index) => {
            const [source, target] = branch.tokens.slice(index, index + 2);
            if (!source || !target) throw new Error("Flashprofits returned an incomplete path.");
            return {
              source: displayToken(source),
              target: displayToken(target),
              address: pool,
              key: venues[branch.venue].label,
              value: Number(branch.inputAmount),
            };
          })
        ),
      },
    };
    const executor = address.safeParse(process.env.FLASHPROFITS_EXACT_OUTPUT_ADDRESS);
    const expectedCode = hash.safeParse(process.env.FLASHPROFITS_EXACT_OUTPUT_CODE_HASH);
    const expectedRouterCode = hash.safeParse(
      process.env.FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASH
    );
    if (!client || !executor.success || !expectedCode.success) return [quote];
    const to = executor.data;
    try {
      const executionBranches = branches.map((branch) => ({
        venue: venues[branch.venue].id,
        path: branch.reversePath,
        output: branch.outputAmount,
      }));
      const additionalHashes = routerHashes.parse(
        JSON.parse(process.env.FLASHPROFITS_EXACT_OUTPUT_ROUTER_CODE_HASHES ?? "{}")
      );
      const expectedHashes = new Map(
        Object.entries(additionalHashes).map(([target, hash]) => [
          target.toLowerCase(),
          hash.toLowerCase(),
        ])
      );
      if (expectedRouterCode.success) {
        expectedHashes.set(router.toLowerCase(), expectedRouterCode.data.toLowerCase());
      }
      const [code, boundRouter, block] = await Promise.all([
        client.getCode({ address: to }),
        client.readContract({ address: to, abi: settlementAbi, functionName: "router" }),
        client.getBlock({ blockNumber: BigInt(blockNumber) }),
      ]);
      if (
        !code ||
        keccak256(code).toLowerCase() !== expectedCode.data.toLowerCase() ||
        !sameAddress(router, boundRouter) ||
        block.hash?.toLowerCase() !== blockHash.toLowerCase()
      )
        throw new Error("Exact Output runtime or pinned block could not be verified.");
      const spenders = await Promise.all(
        segments.map(({ venue, reversePath }) =>
          client.readContract({
            address: to,
            abi: settlementAbi,
            functionName: "executionTarget",
            args: [venues[venue].id, reversePath],
          })
        )
      );
      const uniqueSpenders = [
        ...new Set(spenders.map((spender) => spender.toLowerCase() as Address)),
      ];
      const hooks = segments.flatMap(({ pools: [hook], venue, reversePath }) =>
        hook && venue === "uniswap_v4" && reversePath.length === 134
          ? [hook.toLowerCase() as Address]
          : []
      );
      const pendleAssets: Address[] = [];
      for (const branch of segments) {
        const yt =
          branch.venue === "pendle_sy_to_yt" || branch.venue === "pendle_pt_to_yt"
            ? branch.tokens.at(-1)
            : branch.venue === "pendle_yt_to_sy" || branch.venue === "pendle_yt_to_pt"
              ? branch.tokens[0]
              : undefined;
        if (yt) pendleAssets.push(yt.toLowerCase() as Address);
        if (branch.venue.startsWith("pendle_") && venues[branch.venue].encoding === "inverseHint") {
          pendleAssets.push("0x263833d47ea3fa4a30f269323aba6a107f9eb14c");
        }
      }
      await Promise.all(
        segments.map(async (segment, index) => {
          const venue = venues[segment.venue];
          if (!("selector" in venue)) return;
          const market = segment.pools[0];
          if (!market || !sameAddress(spenders[index], pendleLiquidityRouter))
            throw new Error("Unexpected Pendle liquidity router or market.");
          const facetCall = {
            address: pendleLiquidityRouter,
            abi: pendleLiquidityRouterAbi,
            functionName: "selectorToFacet" as const,
            args: [venue.selector] as const,
          };
          const [pinnedFacet, activeFacet, [sy, pt, yt]] = await Promise.all([
            client.readContract({ ...facetCall, blockNumber: BigInt(blockNumber) }),
            client.readContract(facetCall),
            client.readContract({
              address: market,
              abi: pendleMarketAbi,
              functionName: "readTokens",
              blockNumber: BigInt(blockNumber),
            }),
          ]);
          const mint = segment.venue.endsWith("_to_lp");
          const coin =
            segment.venue === "pendle_sy_to_lp" || segment.venue === "pendle_lp_to_sy" ? sy : pt;
          if (
            sameAddress(pinnedFacet, zeroAddress) ||
            !sameAddress(pinnedFacet, activeFacet) ||
            !sameAddress(mint ? segment.tokens[0] : segment.tokens[1], coin)
          )
            throw new Error("Pendle liquidity facet or token identity could not be verified.");
          pendleAssets.push(
            ...[market, activeFacet, yt].map((address) => address.toLowerCase() as Address)
          );
        })
      );
      const verifiedTargets = new Set([...uniqueSpenders, ...hooks, ...pendleAssets]);
      await Promise.all(
        [...verifiedTargets].map(async (spender) => {
          const runtime = await client.getCode({ address: spender });
          if (!runtime || keccak256(runtime).toLowerCase() !== expectedHashes.get(spender))
            throw new Error("An Exact Output venue runtime could not be verified.");
        })
      );
      const tx = {
        to,
        data: encodeFunctionData({
          abi: settlementAbi,
          functionName: "swap",
          args: [
            inputToken,
            outputToken,
            outputAmount,
            maxInputAmount,
            block.timestamp + 180n,
            executionBranches,
          ],
        }),
        value: nativeInput ? maxInputAmount : 0n,
        approval: nativeInput ? null : { token: inputToken, spender: to },
      };
      signal?.throwIfAborted();
      const simulation = await simulateFlashprofitsTrade({
        client,
        swap,
        tx,
        inputAmount: maxInputAmount,
        outputAmount,
        nativeExecutionCost: 0n,
        assets: tokens.map(displayToken),
        strictOutput: true,
        approvals: segments.flatMap(({ tokens: [token] }, index) => {
          const spender = spenders[index];
          return token && !sameAddress(token, zeroAddress) && spender
            ? [{ token, spender: spender.toLowerCase() as Address }]
            : [];
        }),
      });
      return [
        {
          ...quote,
          walletSimulation: {
            gasUsed: simulation.gasUsed,
            approvalGasUsed: simulation.approvalGasUsed,
            outputAmount: simulation.received,
            inputAmount: simulation.sent,
          },
          walletExecution: {
            ...tx,
            value: tx.value.toString(),
            wallet_simulation: {
              effects: simulation.effects,
              gas: simulation.gas.toString(),
              gas_price: simulation.gasPrice.toString(),
            },
          },
        },
      ];
    } catch (error) {
      logger.debug({ error }, "Flashprofits Exact Output wallet simulation failed");
      return [quote];
    }
  } catch (failure) {
    return [
      {
        success: false,
        provider,
        error: failure instanceof Error ? failure : new Error(String(failure)),
      },
    ];
  }
}
