<script lang="ts">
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
  const age = $derived.by(() => {
    if (updatedAt === null || !Number.isFinite(updatedAt)) return null;
    const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
    return `${Math.floor(minutes / 60)}h`;
  });
</script>

<button
  class="trade-button"
  type={form ? "submit" : "button"}
  {form}
  aria-label={label}
  aria-describedby={age === null ? undefined : timerId}
  title={label}
  aria-disabled={loading || disabled}
  onclick={(event) => {
    if (loading || disabled) event.preventDefault();
    else onRefresh?.();
  }}
>
  {#if age === null}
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
    <span id={timerId} class="quote-age" role="timer" aria-label={timerLabel}>
      <span>{age}</span><span>{" ago"}</span>
    </span>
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
  .quote-age {
    display: grid;
    width: 100%;
    font: 500 0.75rem/1.2 system-ui;
    font-variant-numeric: tabular-nums;
    text-align: center;
    text-transform: none;
    letter-spacing: normal;
  }
  .quote-age > span:first-child {
    font-weight: 650;
  }
</style>
