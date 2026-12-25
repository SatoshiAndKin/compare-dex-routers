<script lang="ts">
  import { formatQuoteRates } from "../quote-rates.js";
  let {
    label,
    input,
    inputSymbol,
    output,
    outputSymbol,
  }: {
    label: string;
    input: string;
    inputSymbol: string;
    output: string;
    outputSymbol: string;
  } = $props();
  const rates = $derived(formatQuoteRates(input, inputSymbol, output, outputSymbol));
</script>

{#if rates}
  <div role="group" aria-label={label} class="quote-rates">
    {#each rates as rate}<span>{rate}</span>{/each}
  </div>
{/if}

<style>
  .quote-rates {
    display: grid;
    margin-block-start: var(--control-gap);
    font-size: 0.9375rem;
    line-height: 1.5;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 375px) {
    .quote-rates {
      font-size: 0.875rem;
    }
  }
</style>
