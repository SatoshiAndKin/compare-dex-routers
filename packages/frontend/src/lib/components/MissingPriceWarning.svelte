<script lang="ts">
  let { id }: { id?: string } = $props();
</script>

<div {id} role="alert">
  <strong>DeFiLlama price check unavailable</strong>
  <p>We can’t verify the value of this trade. Check the rate before you swap.</p>
</div>

<style>
  div {
    display: grid;
    gap: var(--control-gap);
    padding: var(--section-gap) var(--card-inset);
    border: 2px solid var(--warning);
    background: var(--warning-bg);
    color: var(--text);
    font-size: 0.9375rem;
    line-height: 1.4;
  }
  strong {
    font-size: 1.125rem;
    color: var(--warning);
    line-height: 1.25;
  }
</style>
