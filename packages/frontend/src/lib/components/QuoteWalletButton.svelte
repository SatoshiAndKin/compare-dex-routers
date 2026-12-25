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
  class="trade-button"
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
