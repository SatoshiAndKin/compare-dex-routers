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
const settlementAbi = parseAbi([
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
  pendle_sy_to_pt: { id: 12, label: "Pendle V2 SY to PT", encoding: "pool" },
} as const;
const venueSchema = z.enum(
  Object.keys(venues) as [keyof typeof venues, ...(keyof typeof venues)[]]
);
const routerHashes = z.record(address, hash);

const schema = z.object({
  blockNumber: z.number().int().positive(),
  blockHash: hash,
  route: z
    .object({
      inputAmount: raw,
      outputAmount: raw,
      maxInputAmount: raw,
      branches: z
        .array(
          z.object({
            venue: venueSchema.default("uniswap_v3"),
            reversePath: z.custom<Hex>(
              (value) => typeof value === "string" && /^0x(?:[0-9a-f]{2}){40,220}$/i.test(value)
            ),
            tokens: z.array(address).min(2).max(6),
            pools: z.array(address).min(1).max(5),
            outputAmount: raw,
            inputAmount: raw,
          })
        )
        .min(1)
        .max(2),
    })
    .nullable(),
});

function sameAddress(left: Address | undefined, right: Address): boolean {
  return left?.toLowerCase() === right.toLowerCase();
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
    const { route, blockHash, blockNumber } = schema.parse(await response.json());
    if (!route) throw new Error("No native Exact Output route is available.");
    const { inputAmount, outputAmount, maxInputAmount, branches } = route;
    const nativeInput = isNativeToken(swap.inputToken);
    const inputToken = nativeInput ? zeroAddress : swap.inputToken;
    const outputToken = isNativeToken(swap.outputToken) ? zeroAddress : swap.outputToken;
    const displayToken = (token: Address): Address =>
      token === zeroAddress ? "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" : token;
    const expectedCap = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
    const liquidityKeys = branches.flatMap((branch) =>
      branch.venue === "uniswap_v4"
        ? [`uniswap_v4:${branch.reversePath.toLowerCase()}`]
        : branch.pools.map((pool) => pool.toLowerCase())
    );
    const validPaths = branches.every(
      ({ venue, tokens, pools, reversePath, inputAmount: branchInput }) => {
        if (
          pools.length !== tokens.length - 1 ||
          !sameAddress(tokens[0], inputToken) ||
          !sameAddress(tokens.at(-1), outputToken)
        )
          return false;

        const allowsNative =
          venue === "uniswap_v4" || venue === "wrapped_ether" || venue === "uniswap_v1";
        if (!allowsNative && tokens.includes(zeroAddress)) return false;
        const { encoding } = venues[venue];
        const path = reversePath.slice(2).toLowerCase();
        if (encoding === "inverseHint") {
          const i = Number.parseInt(path.slice(80, 82), 16);
          const j = Number.parseInt(path.slice(82, 84), 16);
          const coins = venue === "curve_stable_ng" ? 8 : venue === "curve_two_crypto_ng" ? 2 : 3;
          return (
            pools.length === 1 &&
            path.length === 188 &&
            path.slice(0, 40) === outputToken.slice(2).toLowerCase() &&
            path.slice(40, 80) === pools[0]?.slice(2).toLowerCase() &&
            i < coins &&
            j < coins &&
            i !== j &&
            ((venue !== "pendle_pt_to_sy" && venue !== "pendle_yt_to_sy") ||
              (i === 0 && j === 1)) &&
            BigInt(`0x${path.slice(84, 148)}`) === branchInput &&
            path.slice(148) === inputToken.slice(2).toLowerCase()
          );
        }

        if (encoding === "pool") {
          return (
            pools.length === 1 &&
            path.length === 122 &&
            path.slice(0, 40) === outputToken.slice(2).toLowerCase() &&
            path.slice(40, 80) === pools[0]?.slice(2).toLowerCase() &&
            /^(00|01)$/.test(path.slice(80, 82)) &&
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
              (token, index) =>
                path.slice(80 * index, 80 * index + 40) === token.slice(2).toLowerCase()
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
    );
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
        edges: branches.flatMap((branch) =>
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
        executionBranches.map(({ venue, path }) =>
          client.readContract({
            address: to,
            abi: settlementAbi,
            functionName: "executionTarget",
            args: [venue, path],
          })
        )
      );
      const uniqueSpenders = [
        ...new Set(spenders.map((spender) => spender.toLowerCase() as Address)),
      ];
      const hooks = branches.flatMap(({ pools: [hook], venue, reversePath }) =>
        hook && venue === "uniswap_v4" && reversePath.length === 134
          ? [hook.toLowerCase() as Address]
          : []
      );
      const pendleAssets: Address[] = [];
      for (const branch of branches) {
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
        approvals: nativeInput
          ? []
          : uniqueSpenders.map((spender) => ({ token: inputToken, spender })),
      });
      return [
        {
          ...quote,
          walletSimulation: {
            gasUsed: simulation.gasUsed,
            approvalGasUsed: simulation.approvalGasUsed,
            outputAmount: simulation.received,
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
