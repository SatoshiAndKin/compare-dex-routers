<script lang="ts">
  let {
    updatedAt,
    label,
    id,
    now,
  }: {
    updatedAt: number;
    label: string;
    id?: string;
    now?: number;
  } = $props();

  // Venue cards share their clock. The confirmation runs its own only while open.
  let localNow = $state(Date.now());
  $effect(() => {
    if (now !== undefined) return;
    const timer = setInterval(() => {
      localNow = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });
  const age = $derived.by(() => {
    const seconds = Math.max(0, Math.floor(((now ?? localNow) - updatedAt) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
    return `${Math.floor(minutes / 60)}h`;
  });
</script>

<span {id} class="quote-age" role="timer" aria-label={label}>
  <span>{age}</span><span>{" ago"}</span>
</span>

<style>
  .quote-age {
    display: grid;
    width: min(100%, 44px);
    flex: none;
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
