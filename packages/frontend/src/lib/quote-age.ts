import type { Quote } from "./stores/comparisonStore.svelte.js";

export function quoteAgeTime(quote: Quote | null, requestedAt: number | null): number | null {
  return quote?.quote_block ? quote.quote_block.timestamp * 1000 : requestedAt;
}
