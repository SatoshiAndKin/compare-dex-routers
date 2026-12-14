<script lang="ts">
  import InfoPopover from "./InfoPopover.svelte";
  import { positiveSlippageLabel, positiveSlippageExplanation } from "../positive-slippage.js";

  let { provider }: { provider: string } = $props();
  const label = $derived(positiveSlippageLabel(provider));
</script>

{#if label}
  <span class="slippage-warning">
    <InfoPopover label={`${provider}: ${label.toLowerCase()}`}>
      {#snippet icon()}
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M10.3 4.9 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.9a2 2 0 0 0-3.4 0Z"
          />
          <path d="M12 9v4m0 4h.01" />
        </svg>
      {/snippet}
      <strong>{label}</strong>
      <span>{positiveSlippageExplanation(provider)}</span>
    </InfoPopover>
  </span>
{/if}

<style>
  .slippage-warning {
    display: inline-flex;
    flex: none;
  }
  .slippage-warning :global(.info-trigger) {
    color: var(--warning, #b45309);
  }
  .slippage-warning :global(.info-popover) {
    text-align: start;
  }
</style>
