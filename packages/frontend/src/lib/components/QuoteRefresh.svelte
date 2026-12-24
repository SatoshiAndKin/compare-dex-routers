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
    if (updatedAt === null) return "—";
    const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
    return `${Math.floor(minutes / 60)}h`;
  });
</script>

<button
  type={form ? "submit" : "button"}
  {form}
  aria-label={label}
  aria-describedby={timerId}
  title={label}
  aria-disabled={loading || disabled}
  onclick={(event) => {
    if (loading || disabled) event.preventDefault();
    else onRefresh?.();
  }}
>
  <span id={timerId} class="quote-age" role="timer" aria-label={timerLabel}>
    <span>{age}</span>{#if updatedAt !== null}<span>{" ago"}</span>{/if}
  </span>
</button>

<style>
  button {
    grid-area: refresh;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    text-decoration: underline;
    background: transparent;
    color: var(--text-muted);
  }
  button:hover {
    background: var(--bg-hover);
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
