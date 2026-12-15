<script lang="ts">
  import type { Address } from "viem";
  import { addressExplorer } from "../explorers.js";
  import { preferencesStore } from "../stores/preferencesStore.svelte.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import TransactionLink from "./TransactionLink.svelte";

  interface Props {
    /** Called when the connect button is clicked (to open provider menu) */
    onConnectClick?: () => void;
    onWatchClick?: () => void;
    watchAddress?: Address | null;
  }

  const { onConnectClick, onWatchClick, watchAddress }: Props = $props();

  const explorer = $derived.by(() => {
    const { address, chainId } = walletStore;
    if (!address) return null;
    const chain = chainId ?? 1;
    return (
      addressExplorer(chain, address, preferencesStore.getExplorerUrl(chain)) ??
      addressExplorer(1, address, preferencesStore.getExplorerUrl(1))
    );
  });
</script>

{#if walletStore.address}
  {@const profile = walletStore.ensProfile}
  <div class="wallet-connected">
    <div class="wallet-identity">
      {#if explorer}
        <a
          class={profile ? "ens-profile" : "connected-address"}
          href={explorer.url}
          title="View wallet on {explorer.name}"
          target="_blank"
          rel="noopener noreferrer"
        >
          {#if profile?.avatar}
            {#key profile.avatar}
              <img
                class="ens-avatar"
                src={profile.avatar}
                alt=""
                width="20"
                height="20"
                referrerpolicy="no-referrer"
                onerror={(event) => event.currentTarget.setAttribute("hidden", "")}
              />
            {/key}
          {/if}
          <span>{profile?.name ?? walletStore.address}</span>
        </a>
      {:else}
        <span
          class="connected-address"
          role="status"
          aria-label="Connected wallet address"
          title="Connected wallet address"
        >
          {walletStore.address}
        </span>
      {/if}
    </div>
    <button
      type="button"
      class="disconnect-btn"
      onclick={() => walletStore.disconnect()}
      aria-label="Disconnect"
      title="Disconnect"
    >
      ×
    </button>
  </div>
{:else}
  <div class="wallet-controls">
    <button
      type="button"
      class="connect-btn"
      onclick={(event) => {
        event.currentTarget.focus();
        onConnectClick?.();
      }}
      disabled={walletStore.isConnecting}
      aria-label={walletStore.isConnecting ? "Connecting wallet..." : "Connect wallet"}
    >
      {walletStore.isConnecting ? "Connecting..." : "Connect Wallet"}
    </button>
    {#if onWatchClick}
      <button
        type="button"
        class="watch-btn"
        class:watching={watchAddress}
        aria-label={watchAddress ? "Manage watched address" : "Watch address"}
        aria-haspopup="dialog"
        title={watchAddress ? "Manage watched address" : "Watch address"}
        onclick={(event) => {
          event.currentTarget.focus();
          onWatchClick();
        }}
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path d="M2 12s3-6 10-6 10 6 10 6-3 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="2.5" />
        </svg>
        <span>Watch</span>
      </button>
    {/if}
  </div>
  {#if watchAddress}
    <div class="watched-address" role="status">
      <span>Watching</span> <code>{watchAddress}</code>
    </div>
  {/if}
{/if}
{#if walletStore.message}
  <div class="wallet-message" class:error={walletStore.messageIsError} role="status">
    {walletStore.message}
    {#if walletStore.messageTransaction}
      · <TransactionLink transaction={walletStore.messageTransaction} />
    {/if}
  </div>
{/if}

<style>
  .wallet-connected {
    display: flex;
    align-items: center;
    gap: 0.125rem;
    justify-content: flex-end;
    min-width: 0;
  }

  .wallet-identity {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .wallet-identity a {
    display: flex;
    align-items: center;
    min-height: 44px;
    text-decoration: underline;
  }

  .wallet-identity a > span {
    min-width: 0;
  }

  .ens-profile {
    gap: 0.25rem;
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.2;
  }

  .ens-avatar {
    flex: none;
    object-fit: cover;
    border-radius: 50%;
  }

  .connected-address {
    display: block;
    font-family: monospace;
    font-size: 0.75rem;
    line-height: 1.2;
    color: var(--text-muted, #666);
  }

  .wallet-controls {
    display: flex;
    gap: 0.25rem;
    align-items: stretch;
    container-type: inline-size;
  }

  .watch-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    min-width: 44px;
    min-height: 44px;
    padding: 0 0.375rem;
    border: 1px solid var(--border-light);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 0.8rem;
    font-weight: 600;
    text-transform: none;
    letter-spacing: normal;
    cursor: pointer;
  }

  .watch-btn:hover {
    background: var(--bg-hover);
  }

  .watch-btn.watching {
    border-color: var(--accent);
    color: var(--accent);
  }

  .watched-address {
    margin-top: 0.25rem;
    color: var(--text-muted);
    font-size: 0.75rem;
    overflow-wrap: anywhere;
  }

  @container (max-width: 214px) {
    .watch-btn svg {
      display: none;
    }
  }

  .connect-btn {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0 0.25rem;
    font-size: 0.9rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    border: 0;
    background: var(--accent, #0055ff);
    color: var(--text-inverse, #fff);
    transition: background 0.1s;
    text-transform: none;
    letter-spacing: normal;
  }

  .connect-btn:hover:not(:disabled) {
    background: var(--accent-hover, #0046cc);
    border-color: var(--accent-hover, #0046cc);
  }

  .connect-btn:focus {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: 2px;
  }

  .connect-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .disconnect-btn {
    align-self: flex-start;
    flex: 0 0 2rem;
    min-height: 44px;
    padding: 0;
    font-size: 1.25rem;
    font-family: inherit;
    line-height: 1;
    cursor: pointer;
    background: transparent;
    border: 0;
    color: var(--text-muted, #666);
    transition: background 0.1s;
  }

  .disconnect-btn:hover {
    background: var(--bg-hover, rgba(0, 0, 0, 0.05));
  }

  .disconnect-btn:focus {
    outline: 2px solid var(--text-muted, #666);
    outline-offset: 2px;
  }

  .wallet-message {
    font-size: 0.78rem;
    margin: 0;
    color: var(--text-muted, #666);
  }

  .wallet-message.error {
    color: var(--error, #cc0000);
  }
</style>
