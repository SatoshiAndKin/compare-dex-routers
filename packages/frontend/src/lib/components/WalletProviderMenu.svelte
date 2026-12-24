<script lang="ts">
  import { tick } from "svelte";
  import { isAddress, type Address } from "viem";
  import { normalize } from "viem/ens";
  import DisclosureChevron from "./DisclosureChevron.svelte";
  import { dialogFocus } from "../dialog-focus.js";
  import { lookupEnsAddress } from "../ens-profile.js";
  /**
   * WalletProviderMenu — modal for selecting a wallet provider.
   *
   * Discovers injected wallets via EIP-6963 announceProvider events.
   * Loads the pinned WalletConnect bundle on demand.
   */
  import { walletStore, type EIP6963ProviderDetail } from "../stores/walletStore.svelte.js";

  interface Props {
    /** WalletConnect project ID from server config */
    projectId: string;
    /** Whether the menu is currently open */
    isOpen: boolean;
    /** Called when the menu should close */
    onClose: () => void;
    watchAddress: Address | null;
    watchName?: string;
    onWatchAddressChange: (address: Address | null, name?: string) => void;
  }

  const { projectId, isOpen, onClose, watchAddress, watchName, onWatchAddressChange }: Props =
    $props();
  const watchId = $props.id();
  let watchExpanded = $state(false);
  let watchInput = $state<HTMLInputElement>();
  let draft = $state("");
  let watchError = $state("");
  let lookup = $state<symbol>();

  function resetLookup(): void {
    lookup = undefined;
    watchError = "";
  }

  function closeMenu(): void {
    resetLookup();
    onClose();
  }

  async function toggleWatch(): Promise<void> {
    resetLookup();
    watchExpanded = !watchExpanded;
    if (!watchExpanded) return;
    draft = watchName ?? watchAddress ?? "";
    await tick();
    watchInput?.focus();
    watchInput?.select();
  }

  function showWatchError(message: string): void {
    watchError = message;
    watchInput?.focus();
  }

  async function submitWatch(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (lookup) return;
    const input = draft.trim();
    if (isAddress(input, { strict: false })) {
      onWatchAddressChange(input);
      closeMenu();
      return;
    }

    let name: string;
    try {
      name = normalize(input);
    } catch {
      name = "";
    }
    if (!name.includes(".")) {
      showWatchError("Enter a full 0x address or ENS name.");
      return;
    }

    const request = (lookup = Symbol());
    watchError = "";
    try {
      const address = await lookupEnsAddress(name);
      if (lookup !== request || !isOpen) return;
      if (!address) {
        showWatchError("This ENS name has no Ethereum address.");
        return;
      }
      onWatchAddressChange(address, name);
      closeMenu();
    } catch {
      if (lookup === request && isOpen) showWatchError("ENS lookup failed. Try again.");
    } finally {
      if (lookup === request) lookup = undefined;
    }
  }

  function stopWatching(): void {
    onWatchAddressChange(null);
    closeMenu();
  }

  // Re-request providers each time menu opens (in case new wallets were installed)
  $effect(() => {
    if (isOpen && typeof window !== "undefined") {
      window.dispatchEvent(new Event("eip6963:requestProvider"));
      return resetLookup;
    } else {
      watchExpanded = false;
    }
  });

  // ---------------------------------------------------------------------------
  // Connect handlers
  // ---------------------------------------------------------------------------

  async function handleConnectInjected(detail: EIP6963ProviderDetail): Promise<void> {
    closeMenu();
    await walletStore.connect(detail);
  }

  async function handleConnectWalletConnect(): Promise<void> {
    closeMenu();
    await walletStore.connectWalletConnect(projectId);
  }

  // ---------------------------------------------------------------------------
  // Keyboard / backdrop handling
  // ---------------------------------------------------------------------------

  function handleBackdropClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) {
      closeMenu();
    }
  }

  // WalletConnect SVG icon (inline to avoid extra requests)
  const wcIcon =
    `data:image/svg+xml,` +
    encodeURIComponent(
      '<svg width="32" height="32" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">' +
        '<rect width="32" height="32" rx="6" fill="#3B99FC"/>' +
        '<path d="M10.05 12.36c3.28-3.21 8.62-3.21 11.9 0l.4.39a.41.41 0 0 1 0 .58l-1.35 1.32a.21.21 0 0 1-.3 0l-.54-.53c-2.29-2.24-6.01-2.24-8.3 0l-.58.57a.21.21 0 0 1-.3 0l-1.35-1.32a.41.41 0 0 1 0-.58l.42-.43ZM24.75 15.1l1.2 1.18a.41.41 0 0 1 0 .58l-5.43 5.31a.42.42 0 0 1-.6 0l-3.85-3.77a.1.1 0 0 0-.15 0l-3.85 3.77a.42.42 0 0 1-.6 0l-5.42-5.31a.41.41 0 0 1 0-.58l1.2-1.18a.42.42 0 0 1 .6 0l3.85 3.77a.1.1 0 0 0 .15 0l3.85-3.77a.42.42 0 0 1 .6 0l3.85 3.77a.1.1 0 0 0 .15 0l3.85-3.77a.42.42 0 0 1 .6 0Z" fill="#fff"/></svg>'
    );
</script>

{#if isOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="modal-backdrop" onclick={handleBackdropClick}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="modal-content"
      role="dialog"
      aria-modal="true"
      aria-label="Select wallet provider"
      use:dialogFocus={closeMenu}
      tabindex="-1"
    >
      <div class="modal-header">
        <h2 class="modal-title">Connect Wallet</h2>
        <button
          type="button"
          class="close-btn icon-button"
          onclick={closeMenu}
          aria-label="Close wallet menu"
        >
          ×
        </button>
      </div>

      <div class="provider-list" role="list" aria-label="Available wallet providers">
        {#each walletStore.discoveredProviders as detail (detail.info.uuid)}
          <button
            type="button"
            class="provider-option"
            onclick={() => void handleConnectInjected(detail)}
            aria-label="Connect with {detail.info.name}"
          >
            {#if detail.info.icon}
              <img
                class="provider-icon"
                src={detail.info.icon}
                alt="{detail.info.name} icon"
                onerror={(e) => {
                  (e.currentTarget as HTMLImageElement).style.display = "none";
                }}
              />
            {:else}
              <span class="provider-icon-placeholder" aria-hidden="true">🔑</span>
            {/if}
            <span class="provider-name">{detail.info.name}</span>
          </button>
        {/each}

        {#if projectId}
          <button
            type="button"
            class="provider-option"
            onclick={() => void handleConnectWalletConnect()}
            aria-label="Connect with WalletConnect"
          >
            <img class="provider-icon" src={wcIcon} alt="WalletConnect icon" />
            <span class="provider-name">WalletConnect</span>
          </button>
        {/if}

        {#if walletStore.discoveredProviders.length === 0 && !projectId}
          <p class="no-wallet-msg">
            No wallets detected. Install a browser wallet extension to get started.
          </p>
        {/if}
      </div>

      <div class="watch-section accordion">
        <button
          type="button"
          class="disclosure-summary"
          aria-expanded={watchExpanded}
          aria-controls={watchId}
          onclick={toggleWatch}
        >
          {watchAddress ? "Manage watched address" : "Watch an address"}
          <DisclosureChevron open={watchExpanded} />
        </button>
        <div class="details-content" id={watchId} hidden={!watchExpanded}>
          {#if watchExpanded}
            <form class="watch-form" onsubmit={submitWatch}>
              <p>
                View balances and estimate swap costs for this address. Connect a wallet to trade.
              </p>
              <label for="{watchId}-address">Wallet address or ENS name</label>
              <input
                bind:this={watchInput}
                bind:value={draft}
                id="{watchId}-address"
                type="text"
                placeholder="0x… or example.eth"
                autocomplete="off"
                autocapitalize="none"
                spellcheck="false"
                aria-invalid={Boolean(watchError) || undefined}
                aria-describedby="{watchId}-status"
                oninput={resetLookup}
              />
              <div id="{watchId}-status" class="watch-feedback">
                {#if watchError}
                  <p class="watch-error" role="alert">{watchError}</p>
                {:else}
                  <p role="status">{lookup ? "Resolving ENS name…" : ""}</p>
                {/if}
              </div>
              <div class="watch-actions">
                {#if watchAddress}
                  <button type="button" onclick={stopWatching}>Stop watching</button>
                {/if}
                <button type="submit" class="watch-submit" disabled={Boolean(lookup)}>
                  Watch address
                </button>
              </div>
            </form>
          {/if}
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }

  .modal-content {
    background: var(--bg, #fff);
    border: 2px solid var(--border, #333);
    padding: 1.5rem;
    min-width: 300px;
    max-width: 420px;
    width: 100%;
    max-height: 80vh;
    overflow-y: auto;
  }

  .modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 1rem;
  }

  .modal-title {
    margin: 0;
    font-size: 1.1rem;
    font-weight: 700;
  }

  .close-btn {
    background: none;
    font-size: 1.5rem;
    cursor: pointer;
    padding: 0.1rem 0.4rem;
    line-height: 1;
    color: var(--text, #333);
    border-radius: 2px;
  }

  .close-btn:hover {
    background: var(--bg-hover, #eee);
  }

  .close-btn:focus {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: 2px;
  }

  .provider-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .provider-option {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.75rem 1rem;
    background: var(--bg-secondary, #f5f5f5);
    border: var(--control-border);
    cursor: pointer;
    text-align: left;
    font-size: 1rem;
    font-family: inherit;
    font-weight: 500;
    transition: background 0.1s;
    border-radius: 2px;
  }

  .provider-option:hover {
    background: var(--bg-hover, #e8e8e8);
  }

  .provider-option:focus {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: 2px;
  }

  .provider-icon {
    width: 32px;
    height: 32px;
    border-radius: 6px;
    flex-shrink: 0;
  }

  .provider-icon-placeholder {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.4rem;
    flex-shrink: 0;
  }

  .provider-name {
    font-weight: 600;
  }

  .watch-section {
    margin-top: 0.75rem;
  }

  .watch-form {
    display: grid;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);
  }

  .watch-form p {
    margin: 0;
    color: var(--text-muted);
  }

  .watch-form input {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    padding: 0.5rem;
    font-size: 1rem;
  }

  .watch-form .watch-error {
    color: var(--error);
  }

  .watch-feedback {
    min-height: 2lh;
  }

  .watch-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.375rem;
  }

  .watch-actions button {
    min-height: 44px;
    padding: 0.375rem 0.5rem;
    font: inherit;
    cursor: pointer;
    text-transform: none;
    letter-spacing: normal;
  }

  .watch-submit {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--text-inverse);
  }

  .watch-submit:disabled {
    cursor: wait;
    opacity: 0.65;
  }

  .no-wallet-msg {
    color: var(--text-muted, #666);
    font-size: 0.9rem;
    text-align: center;
    padding: 1rem;
    margin: 0;
  }
</style>
