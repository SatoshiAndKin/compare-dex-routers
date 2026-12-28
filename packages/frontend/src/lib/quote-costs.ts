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

type CostField = [label: string, value: string];

function gasCostField(
  quote: Quote,
  basis: QuoteResponse["recommendation_basis"],
  preview: boolean,
  providerCard: boolean
): CostField | null {
  const cost = quote.gas_cost_native;
  if (preview && cost === null) return providerCard ? ["Gas cost", "Requires simulation"] : null;

  if (cost === null && quote.simulation_status === "not_run" && quote.sender)
    return ["Swap gas cost", "Requires simulation"];

  const label =
    basis === "raw_amount" ? "Estimated gas cost (excluded from ranking)" : "Estimated gas cost";
  if (cost === null) return [label, "Unavailable"];
  const usd = formatUsd(quote.gas_cost_usd);
  if (!providerCard) return [label, usd];
  const native = `${cost} ${quote.native_currency}`;
  return [label, quote.gas_cost_usd === null ? native : `${usd} (${native})`];
}

function approvalCostField(quote: Quote, preview: boolean): CostField | null {
  const label = "Required approval gas cost";
  if (quote.approval_gas_used === "0") return [label, "None needed"];
  if (quote.approval_gas_cost_native == null) return preview ? null : [label, "Unavailable"];
  if (quote.approval_gas_cost_usd == null)
    return [label, `${quote.approval_gas_cost_native} ${quote.native_currency}`];
  const usd = formatUsd(quote.approval_gas_cost_usd);
  return [label, quote.gas_cost_native === null ? usd : `${usd} (included above)`];
}

export function quoteCostFields(
  quote: Quote,
  basis: QuoteResponse["recommendation_basis"],
  walletConnected: boolean,
  providerCard = false
): CostField[] {
  const preview = !walletConnected && isPreviewQuote(quote);
  const fields: CostField[] = [];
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
  const gas = gasCostField(quote, basis, preview, providerCard);
  if (gas) fields.push(gas);
  const approval = approvalCostField(quote, preview);
  if (approval) fields.push(approval);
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
