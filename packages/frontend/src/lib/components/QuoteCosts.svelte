<script lang="ts">
  import type { Quote, QuoteResponse } from "../stores/comparisonStore.svelte.js";
  import { quoteCostFields } from "../quote-costs.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  let { quote, basis }: { quote: Quote; basis: QuoteResponse["recommendation_basis"] } = $props();
  const fields = $derived(quoteCostFields(quote, basis, walletStore.isConnected));
</script>

{#if fields.length}
  <span class="quote-costs">
    {#each fields as [label, value] (label)}
      <span>{label}: <strong>{value}</strong></span>
    {/each}
  </span>
{/if}

<style>
  .quote-costs {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
</style>
