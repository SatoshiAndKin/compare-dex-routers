<script lang="ts">
  import type { Quote, QuoteResponse } from "../stores/comparisonStore.svelte.js";
  import { isPreviewQuote } from "../quote-preview.js";
  import QuoteContracts from "./QuoteContracts.svelte";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import QuoteCosts from "./QuoteCosts.svelte";
  import QuoteSimulation from "./QuoteSimulation.svelte";
  import QuoteWalletButton from "./QuoteWalletButton.svelte";

  let {
    quote,
    recommendationBasis = "none",
    rankingNote = "",
    watching = false,
    close,
  }: {
    quote: Quote;
    recommendationBasis?: QuoteResponse["recommendation_basis"];
    rankingNote?: string;
    watching?: boolean;
    close?: () => void;
  } = $props();

  const accessList = $derived(quote.access_list_comparison);
  const gasDelta = $derived(
    accessList
      ? BigInt(accessList.without_access_list_gas) - BigInt(accessList.with_access_list_gas)
      : 0n
  );
</script>

{#if quote.simulation_status !== "succeeded"}<strong>Quote only</strong>{/if}
{#if quote.execution || !walletStore.isConnected}<QuoteSimulation {quote} />{/if}
<QuoteCosts {quote} basis={recommendationBasis} />
{#if quote.simulation_status === "succeeded" && quote.quoted_output_amount && quote.quoted_output_amount !== quote.output_amount}
  <span>
    Quoted {quote.quoted_output_amount}
    {quote.to_symbol} · Simulated {quote.output_amount}
    {quote.to_symbol}
  </span>
{/if}
{#if !watching && !walletStore.isConnected && isPreviewQuote(quote)}
  <QuoteWalletButton label="Connect wallet to simulate" beforeOpen={close} />
{/if}
<QuoteContracts {quote} />
{#if rankingNote}<span>{rankingNote}</span>{/if}
{#if accessList}
  <span>
    Swap uses <strong>{quote.execution?.access_list ? "Access list" : "No access list"}</strong>
    · {gasDelta === 0n ? "No change" : gasDelta > 0n ? `${gasDelta} saved` : `${-gasDelta} extra`} gas
  </span>
{/if}
