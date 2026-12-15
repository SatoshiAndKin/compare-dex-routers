<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { Address } from "viem";
  import CompareForm from "./lib/components/CompareForm.svelte";
  import QuoteResults from "./lib/components/QuoteResults.svelte";
  import ThemeToggle from "./lib/components/ThemeToggle.svelte";
  import WatchAddressDialog from "./lib/components/WatchAddressDialog.svelte";
  import WalletButton from "./lib/components/WalletButton.svelte";
  import WalletProviderMenu from "./lib/components/WalletProviderMenu.svelte";
  import SwapConfirmationModal from "./lib/components/SwapConfirmationModal.svelte";
  import ChainMismatchWarning from "./lib/components/ChainMismatchWarning.svelte";
  import SettingsModal from "./lib/components/SettingsModal.svelte";

  import { themeStore } from "./lib/stores/themeStore.svelte.js";
  import { preferencesStore } from "./lib/stores/preferencesStore.svelte.js";
  import { parseUrlParams, applyUrlParamsToForm } from "./lib/stores/urlSync.svelte.js";
  import { formStore } from "./lib/stores/formStore.svelte.js";
  import { walletStore } from "./lib/stores/walletStore.svelte.js";
  import { transactionStore } from "./lib/stores/transactionStore.svelte.js";
  import { balanceStore } from "./lib/stores/balanceStore.svelte.js";
  import { configStore } from "./lib/stores/configStore.svelte.js";
  import { settingsStore } from "./lib/stores/settingsStore.svelte.js";
  import { tokenListStore } from "./lib/stores/tokenListStore.svelte.js";
  import { applyDefaults, resolveSelectedTokens } from "./lib/stores/formLifecycle.svelte.js";

  let metadataError = $state<string | null>(null);

  let walletMenuOpen = $state(false);
  let watch = $state<{ address: Address } | null>(null);
  const watchAddress = $derived(watch?.address ?? null);
  let watchDialog: WatchAddressDialog;

  $effect(() => {
    if (walletStore.address) {
      watch = null;
      watchDialog?.close();
    }
  });

  function openWalletMenu(): void {
    walletMenuOpen = true;
  }

  function closeWalletMenu(): void {
    walletMenuOpen = false;
  }

  // ---------------------------------------------------------------------------
  // Wallet menu request from transactionStore (Approve/Swap clicked without wallet)
  // ---------------------------------------------------------------------------

  $effect(() => {
    if (walletStore.walletMenuRequested) {
      walletMenuOpen = true;
      walletStore.ackMenuRequest();
    }
  });

  // ---------------------------------------------------------------------------
  // Re-fetch balances after a transaction or a wallet, chain, or token change
  // ---------------------------------------------------------------------------

  $effect(() => {
    const address = walletStore.address;
    const chainId = walletStore.chainId;
    const selectedChain = formStore.chainId;
    const provider = walletStore.provider;
    const fromToken = formStore.fromToken;
    const toToken = formStore.toToken;

    const from =
      fromToken && fromToken.decimals !== null
        ? { address: fromToken.address, decimals: fromToken.decimals }
        : null;
    const to =
      toToken && toToken.decimals !== null
        ? { address: toToken.address, decimals: toToken.decimals }
        : null;
    if (!address && watch) {
      const watched = watch.address;
      const controller = new AbortController();
      untrack(() => {
        void balanceStore.fetchWatchedBalances(watched, selectedChain, from, to, controller.signal);
      });
      return () => controller.abort();
    }

    if (transactionStore.busy || !address || chainId !== selectedChain || !provider) {
      balanceStore.clear();
      return;
    }

    untrack(() => {
      balanceStore.clearCache();
      void balanceStore.fetchBalances(provider, address, chainId, from, to);
    });
  });

  // ---------------------------------------------------------------------------
  // Resolve token metadata as selections or available lists change.
  $effect(() => {
    const from = formStore.fromToken;
    const to = formStore.toToken;
    const chainId = formStore.chainId;
    const tokens = tokenListStore.allTokens;
    const nativeAssets = configStore.nativeAssets;
    void nativeAssets;
    void from;
    void to;
    void chainId;
    void tokens;
    let active = true;
    untrack(() => {
      metadataError = null;
      void resolveSelectedTokens().then((error) => {
        if (active) metadataError = error;
      });
    });
    return () => {
      active = false;
    };
  });

  onMount(() => {
    let active = true;
    themeStore.init();
    // Discard the removed app-signing settings. They must never affect wallet submission.
    try {
      localStorage.removeItem("compare-dex-settings");
    } catch {
      /* Storage can be unavailable. */
    }
    tokenListStore.startRefresh();
    void tokenListStore.init();
    tokenListStore.loadLocalTokens();
    walletStore.startDiscovery();
    const urlParams = parseUrlParams();
    formStore.isLoading = true;
    if (Object.keys(urlParams).length) applyUrlParamsToForm(urlParams);
    else preferencesStore.applyToForm(formStore.chainId);
    void configStore.init().then(() => {
      if (!active) return;
      void walletStore.restoreSession(configStore.walletConnectProjectId);
      applyDefaults();
      formStore.isLoading = false;
    });
    return () => {
      active = false;
      tokenListStore.stopRefresh();
      walletStore.stopDiscovery();
      transactionStore.cancelSwap();
    };
  });
</script>

<div class="app">
  <header class="app-header">
    <div class="brand">
      <div>
        <h1>Swap Anything</h1>
      </div>
    </div>
    <div class="header-actions">
      <ThemeToggle />
      <a
        href="https://github.com/SatoshiAndKin/compare-dex-routers"
        target="_blank"
        rel="noopener noreferrer"
        class="github-link"
        title="View on GitHub"
        aria-label="View on GitHub"
      >
        <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" aria-hidden="true">
          <path
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
          />
        </svg>
      </a>
      <button
        type="button"
        class="settings-btn"
        aria-label="Open settings"
        aria-expanded={settingsStore.isSettingsOpen}
        onclick={() => settingsStore.openSettings()}
        title="Settings"
      >
        ⚙
      </button>
    </div>
  </header>

  <ChainMismatchWarning />

  <main class="app-main">
    {#if metadataError}<p role="alert">{metadataError}. Select the token again to retry.</p>{/if}
    <CompareForm metadataFailed={metadataError !== null} watching={Boolean(watchAddress)}>
      {#snippet wallet()}
        <WalletButton
          onConnectClick={openWalletMenu}
          onWatchClick={() => watchDialog.open()}
          {watchAddress}
        />
      {/snippet}
    </CompareForm>
    {#if !formStore.nativeConversion}<QuoteResults />{/if}
  </main>
</div>

<WalletProviderMenu
  projectId={configStore.walletConnectProjectId}
  isOpen={walletMenuOpen}
  onClose={closeWalletMenu}
/>

<WatchAddressDialog
  bind:this={watchDialog}
  address={watchAddress}
  onAddressChange={(address) => (watch = address ? { address } : null)}
/>

<SwapConfirmationModal />

<SettingsModal />

<style>
  .app-main {
    background: var(--bg-card);
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--border-light);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 1rem;
    color: var(--text);
    min-width: 0;
  }
  h1 {
    margin: 0;
    line-height: 1.15;
    font-size: clamp(1.25rem, 3vw, 1.75rem);
    color: var(--text);
    font-family: inherit;
  }
  @media (max-width: 600px) {
    .brand {
      gap: 0.5rem;
    }
    .header-actions {
      margin-left: auto;
    }
  }
  .app {
    max-width: 36rem;
    margin: 0 auto;
    padding-inline: 0.5rem;
  }

  .app-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.25rem;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .github-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: var(--bg-card, #fff);
    color: var(--text, #000);
    border: 0;
    cursor: pointer;
    flex-shrink: 0;
    text-decoration: none;
  }

  .github-link:hover {
    background: var(--bg-hover, #f0f0f0);
  }

  .github-link:focus {
    outline: 3px solid var(--accent, #0055ff);
    outline-offset: 0;
  }

  .settings-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: var(--bg-card, #fff);
    color: var(--text, #000);
    border: 0;
    cursor: pointer;
    flex-shrink: 0;
    font-size: 1.125rem;
  }

  .settings-btn:hover {
    background: var(--bg-hover, #f0f0f0);
  }

  .settings-btn:focus {
    outline: 3px solid var(--accent, #0055ff);
    outline-offset: 0;
  }
</style>
