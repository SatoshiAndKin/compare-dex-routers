import {
  isNativeToken,
  prepareQuotes,
  type Config,
  type SuccessfulQuote,
  type SwapParams,
} from "@spandex/core";
import { decodeFunctionData, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import {
  captureSwapSimulation,
  type AccessListComparisonOptions,
} from "./access-list-comparison.js";
import type { PricedQuote } from "./quotes.js";
import { simulateWalletTrade, WalletOutputShortfall } from "./wallet-simulation.js";

// Augustus v6.2 BUY methods with explicit token, amount and beneficiary fields.
const augustus = "0x6a000f20005980200259b80c5102003040001068";
const native = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const buyAbi = parseAbi([
  "struct Order { address srcToken; address destToken; uint256 fromAmount; uint256 toAmount; uint256 quotedAmount; bytes32 metadata; address beneficiary; }",
  "struct UniOrder { address srcToken; address destToken; uint256 fromAmount; uint256 toAmount; uint256 quotedAmount; bytes32 metadata; address beneficiary; bytes pools; }",
  "function swapExactAmountOut(address, Order order, uint256, bytes permit, bytes) payable",
  "function swapExactAmountOutPro(address, Order order, uint256, bytes permit, bytes) payable",
  "function swapExactAmountOutOnUniswapV2(UniOrder order, uint256, bytes permit) payable",
  "function swapExactAmountOutOnUniswapV3(UniOrder order, uint256, bytes permit) payable",
]);

function token(address: Address) {
  return isNativeToken(address) ? native : address.toLowerCase();
}

type Buy = Extract<SwapParams, { mode: "targetOut" }>;
type VeloraQuote = Extract<SuccessfulQuote, { provider: "velora" }>;

function validFunding(quote: VeloraQuote, swap: Buy, cap: bigint, spender?: string) {
  const { approval, txData, inputAmount } = quote;
  const max = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
  if (inputAmount <= 0n || cap < inputAmount || cap > max) return false;
  if (isNativeToken(swap.inputToken)) return !spender && txData.value === cap;
  return (
    (txData.value ?? 0n) === 0n &&
    approval?.token.toLowerCase() === token(swap.inputToken) &&
    approval.spender.toLowerCase() === augustus &&
    (!spender || spender.toLowerCase() === augustus)
  );
}

function buyTransaction(quote: VeloraQuote, swap: Buy, spender?: string) {
  const { txData, approval, inputAmount, outputAmount } = quote;
  const { args } = decodeFunctionData({ abi: buyAbi, data: txData.data });
  const [order, permit] = typeof args[0] === "string" ? [args[1], args[3]] : [args[0], args[2]];
  if (
    swap.chainId !== 1 ||
    txData.to.toLowerCase() !== augustus ||
    permit !== "0x" ||
    order.srcToken.toLowerCase() !== token(swap.inputToken) ||
    order.destToken.toLowerCase() !== token(swap.outputToken) ||
    (order.beneficiary !== zeroAddress &&
      order.beneficiary.toLowerCase() !== swap.swapperAccount.toLowerCase()) ||
    order.quotedAmount !== inputAmount ||
    order.toAmount !== swap.outputAmount ||
    outputAmount !== swap.outputAmount ||
    !validFunding(quote, swap, order.fromAmount, spender)
  )
    throw new Error("Velora BUY transaction does not match the requested trade");
  return {
    maxInputAmount: order.fromAmount,
    tx: {
      to: txData.to,
      data: txData.data,
      value: txData.value ?? 0n,
      approval: isNativeToken(swap.inputToken) ? null : (approval ?? null),
    },
  };
}

export async function priceVeloraBuy(
  quote: VeloraQuote,
  swap: Buy,
  {
    config,
    client,
    simulationReason,
    comparison,
    spender,
    signal,
  }: {
    config: Config;
    simulationReason: string | null;
    client?: PublicClient;
    comparison?: AccessListComparisonOptions;
    spender?: string;
    signal?: AbortSignal;
  }
): Promise<PricedQuote> {
  let trade;
  try {
    trade = buyTransaction(quote, swap, spender);
  } catch {
    return {
      success: false as const,
      provider: quote.provider,
      error: new Error("Invalid or unsupported Velora BUY transaction"),
      simulation: null,
      simulationReason: null,
      preview: !client,
    };
  }
  const price = { ...quote, maxInputAmount: trade.maxInputAmount, preview: !client };
  if (!client || simulationReason) return { ...price, simulation: null, simulationReason };
  const simulate = async (
    candidate: VeloraQuote,
    { tx, maxInputAmount }: ReturnType<typeof buyTransaction>
  ): Promise<PricedQuote> => {
    const captured =
      comparison && captureSwapSimulation(client, { ...tx, from: swap.swapperAccount }, comparison);
    const result = await simulateWalletTrade({
      client: captured?.client ?? client,
      swap,
      tx,
      inputAmount: maxInputAmount,
      outputAmount: swap.outputAmount,
      nativeExecutionCost: 0n,
      venueDirect: true,
      assets: [],
      approvals: [],
    });
    return {
      ...candidate,
      preview: false,
      maxInputAmount,
      outputAmount: swap.outputAmount,
      inputAmount: result.sent,
      simulation: {
        success: true as const,
        outputAmount: result.received,
        gasUsed: result.gasUsed,
        approvalGasUsed: result.approvalGasUsed,
      },
      simulationReason: null,
      ...(captured && { compareAccessList: () => captured.compare(result.gasUsed) }),
      walletExecution: {
        ...tx,
        value: tx.value.toString(),
        ...(result.approvalReset && { approval_reset: true as const }),
        wallet_simulation: {
          effects: result.effects,
          gas: result.gas.toString(),
          gas_price: result.gasPrice.toString(),
        },
      },
    };
  };
  try {
    return await simulate(quote, trade);
  } catch (error) {
    const failed: PricedQuote = {
      ...price,
      simulation: {
        success: false,
        error: error instanceof Error ? error : new Error(String(error)),
      },
      simulationReason: null,
    };
    if (
      !(error instanceof WalletOutputShortfall) ||
      error.missing !== 1n ||
      swap.slippageBps <= 1 ||
      signal?.aborted
    )
      return failed;

    // Augustus can retain one raw output unit. Retry once with a tighter
    // slippage limit and never increase the original wallet spend cap.
    const retry = {
      ...swap,
      outputAmount: swap.outputAmount + 1n,
      slippageBps: Math.floor(swap.slippageBps / 2),
    };
    try {
      const [pending] = await prepareQuotes({
        config,
        swap: retry,
        signal,
        mapFn: async (candidate) => candidate,
      });
      const candidate = await pending;
      if (!candidate?.success || candidate.provider !== "velora") return failed;
      const replacement = buyTransaction(candidate, retry, spender);
      if (replacement.maxInputAmount > trade.maxInputAmount) return failed;
      return await simulate(candidate, replacement);
    } catch {
      signal?.throwIfAborted();
      return failed;
    }
  }
}
