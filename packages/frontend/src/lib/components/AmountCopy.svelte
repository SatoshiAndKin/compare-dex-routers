<script lang="ts">
  let { value, label }: { value: string; label: string } = $props();
  let result = $state<{ amount: string; status: string } | null>(null);
  let request = 0;
  const status = $derived(result?.amount === value ? result.status : "");

  async function copyAmount() {
    const current = ++request;
    const amount = value;
    result = null;
    let message = "Copied";
    try {
      await navigator.clipboard.writeText(amount);
    } catch {
      message = "Copy failed";
    }
    if (request === current) result = { amount, status: message };
  }
</script>

<button
  type="button"
  class="amount-copy"
  aria-label={label}
  title={status || label}
  disabled={!value}
  onclick={() => copyAmount()}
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
    {#if status === "Copied"}
      <path d="m5 12 4 4L19 6" />
    {:else if status === "Copy failed"}
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4m0 4h.01" />
    {:else}
      <path d="M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
      <rect x="3" y="7" width="14" height="14" rx="3" />
    {/if}
  </svg>
</button>
<span class="amount-copy-status" role="status">{status}</span>

<style>
  .amount-copy {
    display: grid;
    place-items: center;
    padding: 0 1rem 0 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
  }
  .amount-copy:enabled {
    cursor: pointer;
  }
  .amount-copy:enabled:hover {
    background: var(--bg-hover);
    color: var(--text);
  }
  .amount-copy:focus-visible {
    outline-offset: -3px;
  }
  .amount-copy:disabled {
    opacity: 0.5;
  }
  .amount-copy-status {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
