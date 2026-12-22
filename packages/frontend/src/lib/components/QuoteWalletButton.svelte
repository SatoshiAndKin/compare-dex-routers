<script lang="ts">
  import { walletStore } from "../stores/walletStore.svelte.js";

  let {
    label,
    ariaLabel = label,
    beforeOpen,
  }: {
    label: string;
    ariaLabel?: string;
    beforeOpen?: () => void;
  } = $props();
</script>

<button
  type="button"
  aria-label={ariaLabel}
  aria-haspopup="dialog"
  disabled={walletStore.isConnecting}
  onclick={(event) => {
    if (beforeOpen) beforeOpen();
    else event.currentTarget.focus();
    walletStore.requestMenu();
  }}
>
  {walletStore.isConnecting ? "Connecting…" : label}
</button>

<style>
  button {
    min-height: 44px;
    padding: 0 0.5rem;
    border: 1px solid var(--accent);
    color: var(--accent);
    font-size: 0.8125rem;
    text-transform: none;
    letter-spacing: normal;
  }
</style>
