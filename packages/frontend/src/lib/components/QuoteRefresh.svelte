<script lang="ts">
  import QuoteAge from "./QuoteAge.svelte";
  let {
    label,
    timerLabel,
    loading,
    updatedAt,
    now,
    disabled = false,
    form,
    onRefresh,
  }: {
    label: string;
    timerLabel: string;
    loading: boolean;
    updatedAt: number | null;
    now: number;
    disabled?: boolean;
    form?: string;
    onRefresh?: () => void;
  } = $props();

  const timerId = $props.id();
</script>

<button
  class="trade-button"
  type={form ? "submit" : "button"}
  {form}
  aria-label={label}
  aria-describedby={updatedAt !== null && Number.isFinite(updatedAt) ? timerId : undefined}
  title={label}
  aria-disabled={loading || disabled}
  onclick={(event) => {
    if (loading || disabled) event.preventDefault();
    else onRefresh?.();
  }}
>
  {#if updatedAt === null || !Number.isFinite(updatedAt)}
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M20 4v5h-5m5 0a8 8 0 1 0 0 6" />
    </svg>
  {:else}
    <QuoteAge id={timerId} label={timerLabel} {updatedAt} {now} />
  {/if}
</button>

<style>
  button {
    grid-area: refresh;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
  }
  button[aria-disabled="true"] {
    opacity: 0.5;
    cursor: default;
  }
</style>
