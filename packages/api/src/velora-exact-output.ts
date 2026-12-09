import { isNativeToken, type SwapParams } from "@spandex/core";
import {
  concatHex,
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  maxUint256,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { z } from "zod";
import { settlementAbi } from "./flashprofits-exact-output.js";
import { simulateFlashprofitsTrade } from "./flashprofits-simulation.js";
import type { FlashprofitsPrice } from "./flashprofits.js";
import { logger } from "./logger.js";

export const veloraProvider = "velora";
const augustus = "0x6A000F20005980200259B80c5102003040001068";
const augustusHash = "0x4cab3b67517db4f72f0915830b95a55f87bd2a2e3e11821c34abbdc3969ea60e";
const executor = "0xa000B020C290d000020AaC04026B5306d60050F0";
const executorHash = "0x7849fbe0b2fbd36a488919bc987006d9e2ab80db42f95ea6542c44ddee8f1063";
const venue = 38;
const buyAbi = parseAbi([
  "struct GenericData { address srcToken; address destToken; uint256 fromAmount; uint256 toAmount; uint256 quotedAmount; bytes32 metadata; address beneficiary; }",
  "function swapExactAmountOut(address executor, GenericData swapData, uint256 partnerAndFee, bytes permit, bytes executorData) payable",
]);
const address = z.custom<Address>(
  (value) => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value)
);
const hex = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x(?:[0-9a-f]{2})*$/i.test(value)
);
const raw = z
  .string()
  .regex(/^[1-9]\d{0,77}$/)
  .refine((value) => BigInt(value) <= maxUint256);
const priceSchema = z.object({
  priceRoute: z.looseObject({
    blockNumber: z.number().int().positive(),
    network: z.literal(1),
    version: z.literal("6.2"),
    side: z.literal("BUY"),
    srcToken: address,
    destToken: address,
    srcAmount: raw,
    destAmount: raw,
    contractAddress: address,
    tokenTransferProxy: address,
    contractMethod: z.literal("swapExactAmountOut"),
    bestRoute: z
      .array(
        z.object({
          swaps: z.array(
            z.object({
              srcToken: address,
              destToken: address,
              swapExchanges: z.array(
                z.object({
                  exchange: z.string(),
                  srcAmount: raw,
                  poolAddresses: z.array(address),
                  data: z.object({
                    path: z.array(z.object({ tokenIn: address, tokenOut: address })),
                  }),
                })
              ),
            })
          ),
        })
      )
      .min(1),
  }),
});
const txSchema = z.object({ to: address, from: address, data: hex, value: z.literal("0") });
const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

export function canRequestVeloraBuy(swap: SwapParams) {
  return (
    swap.chainId === 1 &&
    swap.mode === "targetOut" &&
    !isNativeToken(swap.inputToken) &&
    !isNativeToken(swap.outputToken) &&
    address.safeParse(process.env.FLASHPROFITS_EXACT_OUTPUT_ADDRESS).success &&
    /^0x[0-9a-f]{64}$/i.test(process.env.FLASHPROFITS_EXACT_OUTPUT_CODE_HASH ?? "")
  );
}

async function request(url: URL, signal: AbortSignal, body?: object) {
  const response = await fetch(url, {
    headers: { accept: "application/json", ...(body && { "content-type": "application/json" }) },
    redirect: "error",
    signal,
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  if (!response.ok)
    throw new Error(`Velora Exact Output request failed with status ${response.status}`);
  return response.json() as Promise<unknown>;
}

type Failure = { success: false; provider: typeof veloraProvider; error: Error };

export async function fetchVeloraBuy(
  client: PublicClient,
  swap: Extract<SwapParams, { mode: "targetOut" }>,
  decimals: { inputDecimals: number; outputDecimals: number },
  preview: boolean,
  deadline: number,
  requestSignal?: AbortSignal,
  maxHops?: number
): Promise<FlashprofitsPrice<typeof veloraProvider> | Failure> {
  const timeout = AbortSignal.timeout(deadline);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  const interrupted = Promise.withResolvers<never>();
  const onAbort = () => interrupted.reject(signal.reason);
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", onAbort, { once: true });
    return await Promise.race([
      quoteVeloraBuy(client, swap, decimals, preview, signal, maxHops),
      interrupted.promise,
    ]);
  } catch (error) {
    logger.debug({ error }, "Velora Exact Output request failed");
    return {
      success: false,
      provider: veloraProvider,
      error: new Error("Velora Exact Output could not be verified."),
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function validateCalldata(
  unsigned: unknown,
  to: Address,
  swap: Extract<SwapParams, { mode: "targetOut" }>,
  inputAmount: bigint,
  maxInputAmount: bigint
): Hex {
  const { inputToken, outputToken, outputAmount, swapperAccount } = swap;
  const encoded = txSchema.parse(unsigned);
  const { args } = decodeFunctionData({ abi: buyAbi, data: encoded.data });
  const [routerExecutor, order, , permit] = args;
  if (
    !same(encoded.to, augustus) ||
    !same(encoded.from, to) ||
    !same(routerExecutor, executor) ||
    !same(order.srcToken, inputToken) ||
    !same(order.destToken, outputToken) ||
    !same(order.beneficiary, swapperAccount) ||
    order.fromAmount !== maxInputAmount ||
    order.toAmount !== outputAmount ||
    order.quotedAmount !== inputAmount ||
    permit !== "0x"
  )
    throw new Error("Velora returned unsupported Exact Output calldata.");
  return concatHex([outputToken, encoded.data, inputToken]);
}

function describeRoute(
  priceRoute: z.infer<typeof priceSchema>["priceRoute"],
  inputToken: Address,
  outputToken: Address,
  maxHops?: number
) {
  return priceRoute.bestRoute.flatMap(({ swaps }) => {
    const last = swaps.at(-1);
    if (!last || !same(last.destToken, outputToken))
      throw new Error("Velora did not report a complete route.");
    let previous = inputToken;
    let hops = 0;
    return swaps.flatMap(({ srcToken, destToken, swapExchanges }) => {
      if (!same(previous, srcToken) || !swapExchanges.length)
        throw new Error("Velora did not report a continuous route.");
      previous = destToken;
      hops += Math.max(...swapExchanges.map(({ data }) => data.path.length));
      if (maxHops !== undefined && hops > maxHops)
        throw new Error("Velora route exceeds the requested hop limit.");
      return swapExchanges.flatMap(({ exchange, srcAmount, poolAddresses, data: { path } }) => {
        const lastHop = path.at(-1);
        if (path.length !== poolAddresses.length || !lastHop || !same(lastHop.tokenOut, destToken))
          throw new Error("Velora did not report all route tokens.");
        let previousToken = srcToken;
        return poolAddresses.map((pool, index) => {
          const hop = path[index];
          if (!hop || !same(hop.tokenIn, previousToken))
            throw new Error("Velora did not report a continuous pool path.");
          previousToken = hop.tokenOut;
          return {
            source: hop.tokenIn,
            target: hop.tokenOut,
            address: pool,
            key: exchange,
            value: Number(srcAmount),
          };
        });
      });
    });
  });
}

async function quoteVeloraBuy(
  client: PublicClient,
  swap: Extract<SwapParams, { mode: "targetOut" }>,
  decimals: { inputDecimals: number; outputDecimals: number },
  preview: boolean,
  signal: AbortSignal,
  maxHops?: number
): Promise<FlashprofitsPrice<typeof veloraProvider>> {
  const to = address.parse(process.env.FLASHPROFITS_EXACT_OUTPUT_ADDRESS);
  const runtime = process.env.FLASHPROFITS_EXACT_OUTPUT_CODE_HASH?.toLowerCase();
  const { inputToken, outputToken, outputAmount, swapperAccount } = swap;
  const pair = {
    srcToken: inputToken,
    destToken: outputToken,
    srcDecimals: decimals.inputDecimals,
    destDecimals: decimals.outputDecimals,
  };
  const url = new URL("https://api.velora.xyz/prices");
  url.search = new URLSearchParams({
    ...pair,
    srcDecimals: String(pair.srcDecimals),
    destDecimals: String(pair.destDecimals),
    amount: outputAmount.toString(),
    side: "BUY",
    version: "6.2",
    network: "1",
  }).toString();
  const [payload, code, routerCode, executorCode] = await Promise.all([
    request(url, signal),
    client.getCode({ address: to }),
    client.getCode({ address: augustus }),
    client.getCode({ address: executor }),
  ]);
  if (
    !code ||
    keccak256(code) !== runtime ||
    !routerCode ||
    keccak256(routerCode) !== augustusHash ||
    !executorCode ||
    keccak256(executorCode) !== executorHash
  )
    throw new Error("Velora Exact Output runtime could not be verified.");

  // Preserve the full vendor object when asking it to encode the unsigned transaction.
  signal.throwIfAborted();
  const { priceRoute: original } = payload as { priceRoute?: unknown };
  const { priceRoute } = priceSchema.parse(payload);
  const inputAmount = BigInt(priceRoute.srcAmount);
  const maxInputAmount = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
  if (
    !same(priceRoute.srcToken, inputToken) ||
    !same(priceRoute.destToken, outputToken) ||
    !same(priceRoute.contractAddress, augustus) ||
    !same(priceRoute.tokenTransferProxy, augustus) ||
    BigInt(priceRoute.destAmount) !== outputAmount ||
    maxInputAmount > maxUint256
  )
    throw new Error("Velora returned incorrect Exact Output quote parameters.");

  const edges = describeRoute(priceRoute, inputToken, outputToken, maxHops);
  const assets = [...new Set(edges.flatMap(({ source, target }) => [source, target]))];
  const [unsigned, block] = await Promise.all([
    request(new URL("https://api.velora.xyz/transactions/1?ignoreChecks=true"), signal, {
      ...pair,
      srcAmount: maxInputAmount.toString(),
      destAmount: outputAmount.toString(),
      priceRoute: original,
      userAddress: to,
      receiver: swapperAccount,
    }),
    client.getBlock({ blockNumber: BigInt(priceRoute.blockNumber) }),
  ]);
  const expires = block.timestamp + 180n;
  if (!block.hash || expires <= BigInt(Math.floor(Date.now() / 1000)))
    throw new Error("The Velora Exact Output quote expired.");
  signal.throwIfAborted();
  const path = validateCalldata(unsigned, to, swap, inputAmount, maxInputAmount);
  const target = await client.readContract({
    address: to,
    abi: settlementAbi,
    functionName: "executionTarget",
    args: [venue, path],
  });
  if (!same(target, augustus)) throw new Error("The settlement runtime does not support Velora.");
  signal.throwIfAborted();
  const quote: FlashprofitsPrice<typeof veloraProvider> = {
    success: true,
    provider: veloraProvider,
    inputAmount,
    outputAmount,
    maxInputAmount,
    route: { nodes: assets.map((token) => ({ address: token })), edges },
  };
  if (preview) return quote;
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
        expires,
        [{ venue, path, output: outputAmount }],
      ],
    }),
    value: 0n,
    approval: { token: inputToken, spender: to },
  };
  const simulation = await simulateFlashprofitsTrade({
    client,
    swap,
    tx,
    inputAmount: maxInputAmount,
    outputAmount,
    nativeExecutionCost: 0n,
    assets,
    strictOutput: true,
    approvals: [{ token: inputToken, spender: augustus }],
  });
  signal.throwIfAborted();
  return {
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
  };
}
