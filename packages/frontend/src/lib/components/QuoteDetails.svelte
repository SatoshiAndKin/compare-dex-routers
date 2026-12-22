<script lang="ts">
  import QuoteWalletButton from "./QuoteWalletButton.svelte";
  import { isPreviewQuote } from "../quote-preview.js";
  import type { Quote, QuoteResponse } from "../stores/comparisonStore.svelte.js";
  import { quoteCostFields } from "../quote-costs.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import DisclosureChevron from "./DisclosureChevron.svelte";
  interface Props {
    quote: Quote;
    gasPriceGwei?: string | null;
    recommendationBasis?: QuoteResponse["recommendation_basis"];
    usdConversion?: QuoteResponse["usd_conversion"];
    open?: boolean;
  }
  let {
    quote,
    gasPriceGwei = null,
    recommendationBasis = "none",
    usdConversion = null,
    open = $bindable(false),
  }: Props = $props();
  const accessListFields = $derived.by(() => {
    const comparison = quote.access_list_comparison;
    if (comparison === undefined) return [];
    if (!comparison) return [["Access-list comparison", "Unavailable"]];
    const gasDelta =
      BigInt(comparison.without_access_list_gas) - BigInt(comparison.with_access_list_gas);
    return [
      ["Gas without access list", comparison.without_access_list_gas],
      ["Gas with access list", comparison.with_access_list_gas],
      ...(quote.execution
        ? [["Swap uses", quote.execution.access_list ? "Access list" : "No access list"]]
        : []),
      [
        "Access-list gas difference",
        gasDelta === 0n ? "No change" : gasDelta > 0n ? `${gasDelta} saved` : `${-gasDelta} extra`,
      ],
    ];
  });
  const fields = $derived(
    [
      ["From", `${quote.from_symbol} ${quote.from}`],
      ["To", `${quote.to_symbol} ${quote.to}`],
      ["Sender", quote.sender],
      ["Slippage", `${quote.slippage_bps} bps`],
      ["Router Address", quote.execution?.to],
      ["Router Calldata", quote.execution?.data],
      ["Router Value (wei)", quote.execution?.value],
      ["Input Amount (base units)", quote.input_amount_raw],
      ...(quote.quoted_output_amount && quote.simulation_status === "succeeded"
        ? [
            ["Quoted output", `${quote.quoted_output_amount} ${quote.to_symbol}`],
            ["Simulated output", `${quote.output_amount} ${quote.to_symbol}`],
          ]
        : []),
      ["Output Amount (base units)", quote.output_amount_raw],
      ["Approval Token", quote.execution?.approval?.token],
      ["Approval Spender", quote.execution?.approval?.spender],
      ["Swap Gas Units", quote.gas_used],
      ...accessListFields,
      ["Required Approval Gas Units", quote.approval_gas_used],
      [
        quote.gas_used === null ? "Next Setup Gas Units" : "Deployment Gas Units",
        quote.setup_gas_used,
      ],
      [
        "Gas Price",
        (gasPriceGwei ?? quote.gas_price_gwei) === null
          ? null
          : `${gasPriceGwei ?? quote.gas_price_gwei} gwei`,
      ],
      ...quoteCostFields(quote, recommendationBasis, walletStore.isConnected),
      [
        "Gas cost in native currency",
        quote.gas_cost_native === null ? null : `${quote.gas_cost_native} ${quote.native_currency}`,
      ],
      [
        "Approval cost in native currency",
        quote.approval_gas_cost_native === null
          ? null
          : `${quote.approval_gas_cost_native} ${quote.native_currency}`,
      ],
      [
        "Comparison value in native currency",
        recommendationBasis === "gas_adjusted" && quote.net_value_native !== null
          ? `${quote.net_value_native} ${quote.native_currency}`
          : null,
      ],
      [
        "USD conversion",
        usdConversion
          ? `1 ${quote.native_currency} = $${usdConversion.native_price_usd}`
          : "USD unavailable",
      ],
      ["Price source", usdConversion?.source],
      [
        "Price updated",
        usdConversion ? new Date(usdConversion.updated_at * 1000).toISOString() : null,
      ],
    ].filter((field) => field[1] !== null && field[1] !== undefined)
  );
</script>

<div class="quote-details">
  <button
    type="button"
    class="details-toggle"
    class:open
    aria-expanded={open}
    onclick={() => {
      open = !open;
    }}
  >
    Details
    <DisclosureChevron {open} />
  </button>
  {#if open}
    <div class="details-content">
      {#if !walletStore.isConnected && isPreviewQuote(quote)}
        <div class="detail-field">
          <span class="detail-label">Gas and approval costs</span>
          <QuoteWalletButton
            label="Connect wallet"
            ariaLabel="Connect wallet for gas and approval costs"
          />
        </div>
      {/if}
      {#each fields as [label, value] (label)}
        <div class="detail-field">
          <span class="detail-label">{label}</span>
          <span class="detail-value mono">{value}</span>
        </div>
      {/each}
      {#if quote.route && quote.route.edges.length > 0}
        <div class="detail-field">
          <span class="detail-label">Route</span>
          {#each quote.route.edges as edge, index (`${edge.key}:${index}`)}
            <div class="detail-value mono">
              {quote.route.nodes.find(
                (node) => node.address.toLowerCase() === edge.source.toLowerCase()
              )?.symbol ?? ""}
              {edge.source} →
              {quote.route.nodes.find(
                (node) => node.address.toLowerCase() === edge.target.toLowerCase()
              )?.symbol ?? ""}
              {edge.target}
              {#if edge.address}<div>Pool: {edge.address}</div>{/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .quote-details {
    margin-top: 0.25rem;
  }

  .details-toggle {
    display: flex;
    justify-content: space-between;
    width: 100%;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem 0;
    background: transparent;
    color: var(--text, #000);
    border: 0;
    cursor: pointer;
    font-size: 0.75rem;
    font-weight: 600;
    font-family: inherit;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .details-toggle:hover {
    background: var(--bg-hover, #e0e0e0);
  }

  .details-toggle:focus {
    outline: 3px solid var(--accent, #0055ff);
    outline-offset: 0;
  }

  .details-toggle.open {
    background: var(--border, #000);
    color: var(--bg-card, #fff);
  }

  .details-content {
    margin-top: 0.5rem;
    padding: 0.5rem 0;
    border: 0;
    background: transparent;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .detail-field {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .detail-label {
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted, #666);
  }

  .detail-value {
    font-size: clamp(0.625rem, 1.6vw, 0.8125rem);
    word-break: break-all;
  }

  .detail-value.mono {
    font-family: monospace;
    word-break: break-all;
  }
</style>
