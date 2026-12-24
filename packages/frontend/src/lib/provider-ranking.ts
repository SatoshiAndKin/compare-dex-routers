import { formatUnits, parseUnits } from "viem";
import { formatUsd } from "./quote-costs.js";
import { formatPriceDifference } from "./quote-rates.js";
import type { Quote, QuoteResponse } from "./stores/comparisonStore.svelte.js";

function formatUsdGap(difference: bigint, unit: bigint, usdPerUnit: string | null): string | null {
  if (usdPerUnit === null || unit <= 0n) return null;
  // Keep one extra decimal for cent rounding and show nonzero sub-cent gaps.
  const usdDecimals = usdPerUnit.split(".")[1]?.length ?? 0;
  const price = parseUnits(usdPerUnit, usdDecimals);
  const mills = (difference * price * 1_000n) / (unit * 10n ** BigInt(usdDecimals));
  return difference > 0n && mills === 0n ? "<$0.01" : formatUsd(formatUnits(mills, 3));
}

type RankedQuote = { quote: Quote; value: bigint };

function gapLabel(
  candidate: RankedQuote,
  leader: RankedQuote,
  second: RankedQuote | undefined,
  nativeUsd: { unit: bigint; price: string | null } | undefined
): string {
  if (!second) return "Only route";
  const first = candidate === leader;
  const reference = first ? second : leader;
  const delta = candidate.value - reference.value;
  const dollarGap = formatUsdGap(
    delta < 0n ? -delta : delta,
    nativeUsd?.unit ?? reference.value,
    nativeUsd ? nativeUsd.price : reference.quote.trade_value_usd
  );
  const money = dollarGap ? ` (${dollarGap})` : "";
  if (candidate.value === leader.value && leader.value === second.value)
    return `0%${money} · Tied for first`;
  const direction = first ? "ahead of" : "behind";
  const gap =
    reference.value === 0n
      ? (dollarGap ?? "Ranked")
      : `${formatPriceDifference(candidate.value, reference.value)}${money}`;
  return `${gap} ${direction} ${reference.quote.provider}`;
}

export function rankProviderQuotes(
  quotes: Quote[],
  mode: Quote["mode"],
  rate: QuoteResponse["gas_adjusted_rate"],
  nativePriceUsd: string | undefined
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
    const nativeUsd = conversion
      ? {
          unit: 10n ** BigInt(conversion.native_decimals) * tokenUnit,
          price: nativePriceUsd ?? null,
        }
      : undefined;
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
      labels.set(candidate.quote.provider, gapLabel(candidate, leader, second, nativeUsd));
    }
  }
  return { bestProvider, groups, labels };
}
