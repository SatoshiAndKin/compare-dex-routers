import { parseUnits } from "viem";
import type { CompareParams, Quote } from "./stores/comparisonStore.svelte.js";

export function isPreviewQuote(quote: Quote): boolean {
  return quote.sender === null && quote.simulation_status === "not_run";
}

export function canQuoteWallet(
  params: CompareParams,
  balance: bigint | null,
  decimals: number
): boolean {
  if (!params.sender || balance === null) return false;
  if (params.mode === "exactOut") return false;
  try {
    const input = parseUnits(params.amount, decimals);
    return input > 0n && balance >= input;
  } catch {
    return false;
  }
}
