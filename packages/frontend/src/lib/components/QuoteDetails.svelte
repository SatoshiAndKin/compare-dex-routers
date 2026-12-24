<script lang="ts">
  import type { Snippet } from "svelte";
  import QuoteWalletButton from "./QuoteWalletButton.svelte";
  import { isPreviewQuote } from "../quote-preview.js";
  import type { Quote, QuoteResponse } from "../stores/comparisonStore.svelte.js";
  import { quoteCostFields } from "../quote-costs.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import DisclosureChevron from "./DisclosureChevron.svelte";
  interface Props {
    quote: Quote;
    isRecommended?: boolean;
    tools?: Snippet;
    gasPriceGwei?: string | null;
    recommendationBasis?: QuoteResponse["recommendation_basis"];
    usdConversion?: QuoteResponse["usd_conversion"];
    open?: boolean;
    watching?: boolean;
  }
  let {
    quote,
    isRecommended = false,
    tools,
    gasPriceGwei = null,
    recommendationBasis = "none",
    usdConversion = null,
    watching = false,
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
      ["Max slippage", `${quote.slippage_bps} bps`],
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

<div class="quote-details accordion">
  <button
    type="button"
    class="disclosure-summary"
    aria-expanded={open}
    onclick={() => {
      open = !open;
    }}
  >
    <span class="route-title">
      <span>Details · <strong>{quote.provider}</strong></span>
      {#if quote.simulation_status !== "succeeded"}
        <span class="route-status">Quote only</span>
      {:else if isRecommended}
        <span class="route-status recommended">Recommended</span>
      {/if}
    </span>
    <DisclosureChevron {open} />
  </button>
  {#if tools}
    <div class="route-tools">{@render tools()}</div>
  {/if}
  {#if open}
    <div class="details-content">
      {#if !watching && !walletStore.isConnected && isPreviewQuote(quote)}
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
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
  }
  .route-title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--control-gap) var(--section-gap);
    text-align: start;
  }
  .route-status {
    font-size: 0.875rem;
    color: var(--text-muted);
  }
  .route-status.recommended {
    color: var(--success-text);
  }
  .route-tools {
    display: flex;
    gap: var(--control-gap);
  }
  .details-content {
    grid-column: 1 / -1;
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
