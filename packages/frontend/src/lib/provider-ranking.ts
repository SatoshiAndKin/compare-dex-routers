import { parseUnits } from "viem";
import { formatPriceDifference } from "./quote-rates.js";
import type { Quote, QuoteResponse } from "./stores/comparisonStore.svelte.js";

export function rankProviderQuotes(
  quotes: Quote[],
  mode: Quote["mode"],
  rate: QuoteResponse["gas_adjusted_rate"]
) {
  const exactOut = mode === "exactOut";
  const labels = new Map<string, string>();
  const groups: { simulated: boolean; quotes: Quote[] }[] = [];
  let bestProvider: string | undefined;
  for (const simulated of [true, false]) {
    const group = quotes.filter((quote) => (quote.simulation_status === "succeeded") === simulated);
    // Compare simulations only with each other. Use one basis for the entire group.
    const conversion =
      simulated && group.every((quote) => quote.gas_cost_native !== null) ? rate : undefined;
    const nativePerToken = BigInt(conversion?.native_raw_per_token ?? "1");
    const tokenUnit = 10n ** BigInt(conversion?.token_decimals ?? 0);
    const ranked = group
      .map((quote) => {
        const raw = BigInt(exactOut ? quote.input_amount_raw : quote.output_amount_raw);
        const gas =
          conversion && quote.gas_cost_native !== null
            ? parseUnits(quote.gas_cost_native, conversion.native_decimals) * tokenUnit
            : 0n;
        return { quote, value: raw * nativePerToken + (exactOut ? gas : -gas) };
      })
      .sort((a, b) => {
        if (a.value === b.value) return 0;
        return (exactOut ? a.value < b.value : a.value > b.value) ? -1 : 1;
      });
    const [leader, second] = ranked;
    if (!leader) continue;
    bestProvider ??= leader.quote.provider;
    groups.push({ simulated, quotes: simulated ? ranked.map(({ quote }) => quote) : group });
    for (const candidate of ranked) {
      let label = "Only route";
      if (second) {
        if (candidate.value === leader.value && leader.value === second.value) {
          label = "0% · Tied for first";
        } else {
          const first = candidate === leader;
          const reference = first ? second : leader;
          const direction = first ? "ahead of" : "behind";
          label =
            reference.value === 0n
              ? `Ranked ${direction} ${reference.quote.provider}`
              : `${formatPriceDifference(candidate.value, reference.value)} ${direction} ${reference.quote.provider}`;
        }
      }
      labels.set(candidate.quote.provider, label);
    }
  }
  return { bestProvider, groups, labels };
}
