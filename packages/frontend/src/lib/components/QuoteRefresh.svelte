<script lang="ts">
  let {
    label,
    timerLabel,
    loading,
    updatedAt,
    now,
    disabled = false,
    compactAge = false,
    form,
    onRefresh,
  }: {
    label: string;
    timerLabel: string;
    loading: boolean;
    updatedAt: number | null;
    now: number;
    disabled?: boolean;
    compactAge?: boolean;
    form?: string;
    onRefresh?: () => void;
  } = $props();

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
  title={label}
  aria-disabled={loading || disabled}
  onclick={(event) => {
    if (loading || disabled) event.preventDefault();
    else onRefresh?.();
  }}
>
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
</button>
<span class="quote-age" role="timer" aria-label={timerLabel}>
  {age}{#if updatedAt !== null}<span class={{ compactAge }}>{" ago"}</span>{/if}
</span>

<style>
  button {
    grid-area: refresh;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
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
    grid-area: age;
    align-self: start;
    color: var(--text-muted);
    min-width: 9ch;
    font: 0.6875rem monospace;
    white-space: nowrap;
  }
  @container (max-width: 19rem) {
    .compactAge {
      display: none;
    }
  }
</style>
