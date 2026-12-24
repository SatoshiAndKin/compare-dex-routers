import { isPreviewQuote } from "./quote-preview.js";
import type { Quote, QuoteResponse } from "./stores/comparisonStore.svelte.js";

export function formatUsd(value: string | null | undefined): string {
  if (value == null) return "USD unavailable";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "USD unavailable";
  const [, sign, whole = "0", fraction = ""] = match;
  const nonzero = /[1-9]/.test(whole + fraction);
  if (BigInt(whole) === 0n && fraction.padEnd(2, "0").slice(0, 2) === "00" && nonzero)
    return sign ? "−<$0.01" : "<$0.01";
  const cents =
    BigInt(whole) * 100n +
    BigInt(fraction.padEnd(2, "0").slice(0, 2)) +
    (Number(fraction[2] ?? "0") >= 5 ? 1n : 0n);
  const dollars = (cents / 100n).toLocaleString("en-US");
  return `${sign && nonzero ? "−" : ""}$${dollars}.${(cents % 100n).toString().padStart(2, "0")}`;
}

export function quoteCostFields(
  quote: Quote,
  basis: QuoteResponse["recommendation_basis"],
  walletConnected: boolean,
  providerCard = false
): [string, string][] {
  const preview = !walletConnected && isPreviewQuote(quote);
  const fields: [string, string][] = [];
  if (providerCard && quote.simulation_status === "succeeded") {
    fields.push([
      quote.mode === "exactOut" ? "Simulated input value" : "Simulated output value",
      quote.trade_value_usd != null
        ? formatUsd(quote.trade_value_usd)
        : quote.trade_value_native === null
          ? "Unavailable"
          : `${quote.trade_value_native} ${quote.native_currency}`,
    ]);
  }
  if (!preview || quote.gas_cost_native !== null) {
    const nativeGas = `${quote.gas_cost_native} ${quote.native_currency}`;
    const usdGas = formatUsd(quote.gas_cost_usd);
    fields.push([
      basis === "raw_amount" ? "Estimated gas cost (excluded from ranking)" : "Estimated gas cost",
      quote.gas_cost_native === null
        ? "Unavailable"
        : !providerCard
          ? usdGas
          : quote.gas_cost_usd === null
            ? nativeGas
            : `${usdGas} (${nativeGas})`,
    ]);
  }
  if (providerCard && preview && quote.gas_cost_native === null) {
    fields.push(["Gas cost", "Requires simulation"]);
  }
  if (!preview || quote.approval_gas_used === "0" || quote.approval_gas_cost_native != null) {
    fields.push([
      "Required approval gas cost",
      quote.approval_gas_used === "0"
        ? "None needed"
        : quote.approval_gas_cost_native == null
          ? "Unavailable"
          : `${formatUsd(quote.approval_gas_cost_usd)}${quote.gas_cost_native === null ? "" : " (included above)"}`,
    ]);
  }
  if (quote.wallet_setup) {
    const setup = quote.setup_gas_cost_native;
    const cost =
      setup == null
        ? "Unavailable"
        : quote.setup_gas_cost_usd == null
          ? `${setup} ${quote.native_currency}`
          : formatUsd(quote.setup_gas_cost_usd);
    fields.push([
      quote.gas_used === null
        ? "Next setup step gas cost"
        : "Wallet setup gas cost (excluded from ranking)",
      cost,
    ]);
  }
  if (
    basis === "gas_adjusted" &&
    quote.gas_cost_native !== null &&
    quote.trade_value_native !== null &&
    quote.net_value_native !== null
  ) {
    fields.push([
      quote.mode === "exactOut"
        ? "Estimated input cost including gas"
        : "Estimated output value after gas",
      formatUsd(quote.net_value_usd),
    ]);
  }
  return fields;
}
