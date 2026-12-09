import type { SwapParams } from "@spandex/core";
import {
  encodeFunctionData,
  keccak256,
  maxUint256,
  parseAbi,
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
  "struct Branch { bytes path; uint256 output; }",
  "function swap(address inputToken, address outputToken, uint256 exactOutput, uint256 maxInput, uint256 deadline, Branch[] branches) returns (uint256 spent)",
  "function router() view returns (address)",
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
            reversePath: z.custom<Hex>(
              (value) =>
                typeof value === "string" && /^0x[0-9a-f]{40}(?:[0-9a-f]{46}){1,5}$/i.test(value)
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
    const expectedCap = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
    const pools = branches.flatMap((branch) => branch.pools.map((pool) => pool.toLowerCase()));
    const validPaths = branches.every(({ tokens, pools, reversePath }) => {
      const reversed = tokens.toReversed();
      return (
        pools.length === tokens.length - 1 &&
        reversePath.length === 42 + 46 * pools.length &&
        sameAddress(tokens[0], swap.inputToken) &&
        sameAddress(tokens.at(-1), swap.outputToken) &&
        reversed.every(
          (token, index) =>
            reversePath.slice(2 + 46 * index, 42 + 46 * index).toLowerCase() ===
            token.slice(2).toLowerCase()
        )
      );
    });
    if (
      outputAmount !== swap.outputAmount ||
      expectedCap !== maxInputAmount ||
      branches.reduce((sum, branch) => sum + branch.outputAmount, 0n) !== outputAmount ||
      branches.reduce((sum, branch) => sum + branch.inputAmount, 0n) !== inputAmount ||
      pools.length !== new Set(pools).size ||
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
        nodes: tokens.map((token) => ({ address: token })),
        edges: branches.flatMap((branch) =>
          branch.pools.map((pool, index) => {
            const [source, target] = branch.tokens.slice(index, index + 2);
            if (!source || !target) throw new Error("Flashprofits returned an incomplete path.");
            return {
              source,
              target,
              address: pool,
              key: "Uniswap V3",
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
    if (!client || !executor.success || !expectedCode.success || !expectedRouterCode.success)
      return [quote];
    const to = executor.data;
    try {
      const [code, routerCode, boundRouter, block] = await Promise.all([
        client.getCode({ address: to }),
        client.getCode({ address: router }),
        client.readContract({ address: to, abi: settlementAbi, functionName: "router" }),
        client.getBlock({ blockNumber: BigInt(blockNumber) }),
      ]);
      if (
        !code ||
        keccak256(code).toLowerCase() !== expectedCode.data.toLowerCase() ||
        !routerCode ||
        keccak256(routerCode).toLowerCase() !== expectedRouterCode.data.toLowerCase() ||
        !sameAddress(router, boundRouter) ||
        block.hash?.toLowerCase() !== blockHash.toLowerCase()
      )
        throw new Error("Exact Output runtime or pinned block could not be verified.");
      const tx = {
        to,
        data: encodeFunctionData({
          abi: settlementAbi,
          functionName: "swap",
          args: [
            swap.inputToken,
            swap.outputToken,
            outputAmount,
            maxInputAmount,
            block.timestamp + 180n,
            branches.map((branch) => ({ path: branch.reversePath, output: branch.outputAmount })),
          ],
        }),
        value: 0n,
        approval: { token: swap.inputToken, spender: to },
      };
      signal?.throwIfAborted();
      const simulation = await simulateFlashprofitsTrade({
        client,
        swap,
        tx,
        inputAmount: maxInputAmount,
        outputAmount,
        nativeExecutionCost: 0n,
        assets: tokens,
        strictOutput: true,
        approvals: [{ token: swap.inputToken, spender: router }],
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
            value: "0",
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
