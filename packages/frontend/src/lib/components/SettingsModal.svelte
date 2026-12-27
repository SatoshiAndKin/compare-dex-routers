<script lang="ts">
  import { apiClient } from "../api.js";
  import { untrack } from "svelte";
  import FlashAccountUpgrade from "./FlashAccountUpgrade.svelte";
  import QuoteHopLimit from "./QuoteHopLimit.svelte";
  import { dialogFocus } from "../dialog-focus.js";
  /**
   * SettingsModal — gear icon panel for app settings.
   *
   * Sections:
   *   1. Token Lists: toggle/remove existing lists, add new HTTPS list
   *   2. Local Tokens: list/remove, export/import
   *   3. Wallet execution information
   *
   * - Body scroll locked while open
   * - Focus trapped within modal
   * - Escape key closes
   * - Backdrop click closes
   */
  import { settingsStore } from "../stores/settingsStore.svelte.js";
  import {
    FLASHPROFITS_ALLOWED_PATH,
    tokenListStore,
    type TokenListEntry,
  } from "../stores/tokenListStore.svelte.js";
  import {
    DEFAULT_COINBASE_TAKER_FEE_PERCENT,
    preferencesStore,
  } from "../stores/preferencesStore.svelte.js";
  import { formStore } from "../stores/formStore.svelte.js";
  import { comparisonStore } from "../stores/comparisonStore.svelte.js";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { configStore } from "../stores/configStore.svelte.js";

  let refreshingContracts = $state(false);
  let contractStatus = $state("");

  async function refreshContracts() {
    refreshingContracts = true;
    contractStatus = "";
    try {
      const { response } = await apiClient.POST("/flashprofits/wallet-contracts/refresh");
      if (!response.ok) throw new Error("Contract refresh failed");
      comparisonStore.invalidate();
      contractStatus = "Flashprofits contracts updated.";
    } catch {
      contractStatus = "Could not refresh Flashprofits contracts.";
    } finally {
      refreshingContracts = false;
    }
  }

  let tokenSafetyError = $state("");

  function setTokenSafetyFilter(input: HTMLInputElement): void {
    if (!preferencesStore.setTokenSafetyFilter(input.checked)) {
      input.checked = preferencesStore.tokenSafetyFilter;
      tokenSafetyError = "This browser could not save the token safety setting.";
      return;
    }
    tokenSafetyError = "";
    transactionStore.cancelSwap();
    comparisonStore.invalidate();
    tokenListStore.refreshBuiltInList();
  }

  let positiveSlippageError = $state("");

  function setSkipPositiveSlippage(input: HTMLInputElement): void {
    if (!preferencesStore.setSkipPositiveSlippage(input.checked)) {
      input.checked = preferencesStore.skipPositiveSlippage;
      positiveSlippageError = "This browser could not save the positive-slippage setting.";
      return;
    }
    positiveSlippageError = "";
  }

  let coinbaseFee = $state("");
  let coinbaseFeeError = $state("");
  let coinbaseFeeSaved = $state(false);
  let defillamaThreshold = $state("");
  let defillamaThresholdError = $state("");
  let defillamaThresholdSaved = $state(false);

  $effect(() => {
    if (settingsStore.isSettingsOpen) {
      coinbaseFee = untrack(() => preferencesStore.coinbaseTakerFeePercent);
      coinbaseFeeError = "";
      coinbaseFeeSaved = false;
      defillamaThreshold = untrack(() => (preferencesStore.defillamaWarningBps / 100).toFixed(2));
      defillamaThresholdError = "";
      defillamaThresholdSaved = false;
    }
  });

  function saveCoinbaseFee(): void {
    coinbaseFeeError = preferencesStore.setCoinbaseTakerFeePercent(coinbaseFee) ?? "";
    coinbaseFeeSaved = !coinbaseFeeError;
  }

  function saveDefillamaThreshold(): void {
    defillamaThresholdError = preferencesStore.setDefillamaWarningPercent(defillamaThreshold) ?? "";
    defillamaThresholdSaved = !defillamaThresholdError;
  }

  let explorerUrl = $state("");
  let explorerError = $state("");
  let explorerSaved = $state(false);
  const chainName = $derived(
    configStore.supportedChains.find((chain) => chain.id === formStore.chainId)?.name ??
      `chain ${formStore.chainId}`
  );

  $effect(() => {
    if (settingsStore.isSettingsOpen) {
      const chainId = formStore.chainId;
      explorerUrl = untrack(() => preferencesStore.getExplorerUrl(chainId)) ?? "";
      explorerError = "";
      explorerSaved = false;
    }
  });

  function saveExplorer(value: string): void {
    explorerError = preferencesStore.setExplorerUrl(formStore.chainId, value) ?? "";
    explorerSaved = !explorerError;
  }

  // ---------------------------------------------------------------------------
  // Internal state
  // ---------------------------------------------------------------------------

  type AddListForm = { url: string; error: string; pending: boolean };
  const allowListForm = $state<AddListForm>({ url: "", error: "", pending: false });
  const ignoreListForm = $state<AddListForm>({ url: "", error: "", pending: false });

  let fileInputEl = $state<HTMLInputElement | null>(null);
  let importError = $state("");
  let importSuccess = $state("");

  $effect(() => {
    if (settingsStore.isSettingsOpen) {
      allowListForm.url = "";
      allowListForm.error = "";
      ignoreListForm.url = "";
      ignoreListForm.error = "";
      importError = "";
      importSuccess = "";
    }
  });

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  function handleClose(): void {
    settingsStore.closeSettings();
  }

  function focusSettings(node: HTMLElement) {
    const { destroy } = dialogFocus(
      node,
      handleClose,
      settingsStore.focusCoinbaseFee ? "#coinbase-taker-fee" : undefined
    );
    return { destroy };
  }

  function handleBackdropClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) handleClose();
  }

  // -- Token lists --

  async function handleAddList(form: AddListForm, kind?: "ignore"): Promise<void> {
    if (form.pending || !form.url.trim()) return;
    form.error = "";
    form.pending = true;
    const error = await tokenListStore.addList(form.url, kind);
    form.pending = false;
    if (error) form.error = error;
    else form.url = "";
  }

  // -- Local tokens --

  function handleExportTokens(): void {
    const json = tokenListStore.exportLocalTokens();
    if (!json) return;
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "my-tokens.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleImportClick(): void {
    importError = "";
    importSuccess = "";
    fileInputEl?.click();
  }

  function handleFileChange(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      await tokenListStore.refreshBlockedTokens();
      const text = reader.result as string;
      const result = tokenListStore.importLocalTokens(text);
      if ("error" in result) {
        importError = result.error;
        importSuccess = "";
      } else {
        importSuccess = `Imported ${String(result.count)} token${result.count !== 1 ? "s" : ""}`;
        importError = "";
      }
    };
    reader.readAsText(file);
    // Reset input so same file can be selected again
    input.value = "";
  }
</script>

{#if settingsStore.isSettingsOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="modal-overlay" onclick={handleBackdropClick}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      use:focusSettings
      tabindex="-1"
    >
      <div class="modal-header">
        <h2 id="settings-modal-title" class="modal-title">Settings</h2>
        <button
          type="button"
          class="modal-close icon-button"
          aria-label="Close settings"
          onclick={handleClose}
        >
          ×
        </button>
      </div>

      <div class="modal-body">
        {#snippet settingsSwitch(
          name: string,
          checked: boolean,
          change: (input: HTMLInputElement) => void,
          description?: string,
          disabled = false
        )}
          <label class="tokenlist-switch">
            <input
              type="checkbox"
              {checked}
              {disabled}
              onchange={(event) => change(event.currentTarget)}
              aria-describedby={description}
            />
            <span class="tokenlist-switch-track" aria-hidden="true"></span>
            <span>{name}</span>
          </label>
        {/snippet}
        <div class="settings-section">
          <h3 class="settings-section-title">Router preferences</h3>
          <div class="tokenlist-entry" class:error={!!positiveSlippageError}>
            {@render settingsSwitch(
              "Skip routers that keep positive slippage",
              preferencesStore.skipPositiveSlippage,
              setSkipPositiveSlippage,
              "positive-slippage-description",
              transactionStore.busy
            )}
            <p id="positive-slippage-description" class="tokenlist-entry-help">
              Exclude routers that keep or may keep the surplus when a swap executes at a better
              price than quoted.
            </p>
            {#if positiveSlippageError}
              <span class="tokenlist-entry-error" role="alert">{positiveSlippageError}</span>
            {/if}
          </div>
        </div>
        <div class="settings-section">
          <h3 class="settings-section-title">Flashprofits hop limit</h3>
          <QuoteHopLimit />
          <FlashAccountUpgrade refresh={contractStatus} />
          <button
            type="button"
            class="refresh-lists-btn"
            disabled={refreshingContracts || transactionStore.busy}
            onclick={refreshContracts}
          >
            {refreshingContracts ? "Refreshing contracts…" : "Refresh Flashprofits contracts"}
          </button>
          <p class="refresh-note" role="status">
            {contractStatus || "Contract data refreshes after one hour."}
          </p>
          <div class="tokenlist-entry">
            {@render settingsSwitch(
              "Keep one token unit in the Flashprofits account",
              formStore.reserveAtoms,
              (input) => {
                formStore.reserveAtoms = input.checked;
                comparisonStore.invalidate();
              },
              "reserve-atoms-description",
              transactionStore.busy
            )}
            <p id="reserve-atoms-description" class="tokenlist-entry-help">
              On Ethereum, keep one smallest unit of each ERC-20 that starts at zero. The first
              trade can cost more gas. Later trades may cost less. A spender with an existing
              approval can take the retained units.
            </p>
          </div>
        </div>
        <form
          class="settings-section"
          onsubmit={(event) => {
            event.preventDefault();
            saveDefillamaThreshold();
          }}
        >
          <label class="settings-section-title" for="defillama-warning-threshold">
            DeFiLlama warning threshold (%)
          </label>
          <p id="defillama-threshold-note" class="refresh-note">
            Minimum shortfall before gas that triggers a swap warning. Use 0 to warn on any
            shortfall.
          </p>
          <div class="add-list-row">
            <input
              id="defillama-warning-threshold"
              class="add-list-input"
              type="text"
              inputmode="decimal"
              bind:value={defillamaThreshold}
              aria-describedby="defillama-threshold-note"
              aria-invalid={defillamaThresholdError ? "true" : undefined}
              oninput={() => {
                defillamaThresholdError = "";
                defillamaThresholdSaved = false;
              }}
            />
            <button type="submit" class="add-list-btn">Save threshold</button>
          </div>
          {#if defillamaThresholdError}<p role="alert">{defillamaThresholdError}</p>{/if}
          {#if defillamaThresholdSaved}<p role="status">Warning threshold saved.</p>{/if}
        </form>
        <form
          class="settings-section"
          onsubmit={(event) => {
            event.preventDefault();
            saveCoinbaseFee();
          }}
        >
          <h3 class="settings-section-title">Coinbase Advanced</h3>
          <label for="coinbase-taker-fee">Your taker fee (%)</label>
          <p id="coinbase-fee-note" class="refresh-note">
            The default is {DEFAULT_COINBASE_TAKER_FEE_PERCENT}% (U.S. entry tier). Enter your taker
            rate for this market, or leave empty to see prices before fees. Coinbase One Basic does
            not reduce this fee.
          </p>
          <div class="add-list-row">
            <input
              id="coinbase-taker-fee"
              class="add-list-input"
              type="text"
              inputmode="decimal"
              placeholder="Enter your fee"
              bind:value={coinbaseFee}
              aria-describedby="coinbase-fee-note"
              oninput={() => {
                coinbaseFeeError = "";
                coinbaseFeeSaved = false;
              }}
            />
            <button type="submit" class="add-list-btn">Save fee</button>
          </div>
          {#if coinbaseFeeError}<p role="alert">{coinbaseFeeError}</p>{/if}
          {#if coinbaseFeeSaved}<p role="status">Coinbase fee saved.</p>{/if}
        </form>
        <div class="settings-section">
          <label class="settings-section-title" for="explorer-url">
            Block explorer for {chainName}
          </label>
          <p class="refresh-note">
            Leave empty to use the chain default. Custom explorers use /tx/ and /address/ links.
          </p>
          <div class="explorer-controls">
            <input
              id="explorer-url"
              type="url"
              class="add-list-input"
              placeholder="https://eth.blockscout.com"
              bind:value={explorerUrl}
              oninput={() => {
                explorerSaved = false;
                explorerError = "";
              }}
            />
            <button type="button" onclick={() => saveExplorer(explorerUrl)}>Save explorer</button>
            <button
              type="button"
              onclick={() => {
                explorerUrl = "";
                saveExplorer("");
              }}
            >
              Use chain default
            </button>
          </div>
          {#if explorerError}<p role="alert">{explorerError}</p>{/if}
          {#if explorerSaved}<p role="status">Explorer preference saved.</p>{/if}
        </div>
        <!-- ---------------------------------------------------------------- -->
        <!-- Token Lists Section                                               -->
        <!-- ---------------------------------------------------------------- -->
        <div class="settings-section">
          <div class="settings-section-title">Token Lists</div>
          <h3 class="tokenlist-heading">Flashprofits denied token list</h3>
          <div class="tokenlist-entry" class:error={!!tokenSafetyError}>
            {@render settingsSwitch(
              "Filter blocked tokens and routes",
              preferencesStore.tokenSafetyFilter,
              setTokenSafetyFilter,
              "token-safety-description"
            )}
            <p id="token-safety-description" class="tokenlist-entry-help">
              Turn off to add blocked tokens and see a warning before swapping.
            </p>
            {#if tokenSafetyError}
              <span class="tokenlist-entry-error" role="alert">{tokenSafetyError}</span>
            {/if}
          </div>
          <p class="refresh-note">Enabled lists update once per day while this page is open.</p>
          <button
            type="button"
            class="refresh-lists-btn"
            disabled={tokenListStore.isRefreshing}
            onclick={() => {
              void tokenListStore.refresh();
            }}
          >
            {tokenListStore.isRefreshing ? "Refreshing lists…" : "Refresh token lists"}
          </button>
          <p class="refresh-note last-list-update" role="status">
            {#if tokenListStore.lastRefreshedAt}Last list update: {new Date(
                tokenListStore.lastRefreshedAt
              ).toLocaleString()}{/if}
          </p>

          {#snippet tokenListRow(list: TokenListEntry)}
            <div class="tokenlist-entry" class:error={!!list.error}>
              {@render settingsSwitch(list.name, list.enabled, () =>
                tokenListStore.toggleList(list.url)
              )}

              {#if list.error}
                <span class="tokenlist-entry-error" role="status">{list.error}</span>
              {:else}
                <span class="tokenlist-entry-count">
                  {list.tokens.length}
                  {list.tokens.length === 1 ? "token" : "tokens"}
                </span>
              {/if}

              <!-- Remove button (only for custom lists) -->
              {#if list.url !== null && list.url !== FLASHPROFITS_ALLOWED_PATH}
                <button
                  type="button"
                  class="tokenlist-remove-btn icon-button"
                  aria-label="Remove {list.name}"
                  onclick={() => tokenListStore.removeList(list.url!)}
                >
                  ✕
                </button>
              {/if}
            </div>
          {/snippet}

          {#snippet addTokenList(form: AddListForm, label: string, button: string, kind?: "ignore")}
            <div class="add-list-row">
              <input
                type="url"
                class="add-list-input"
                placeholder="https://example.com/tokenlist.json"
                aria-label={label}
                bind:value={form.url}
                onkeydown={(event) => {
                  if (event.key === "Enter") void handleAddList(form, kind);
                }}
              />
              <button
                type="button"
                class="add-list-btn"
                disabled={form.pending || !form.url.trim()}
                aria-busy={form.pending}
                onclick={() => void handleAddList(form, kind)}
              >
                {button}
              </button>
            </div>
            {#if form.error}
              <p class="add-list-error" role="alert">{form.error}</p>
            {/if}
          {/snippet}

          <h3 class="tokenlist-heading">Personal ignore lists</h3>
          <p class="token-safety-help">Hide tokens from both selectors in this browser.</p>
          {#each tokenListStore.lists.filter((list) => list.kind === "ignore") as list (list.url)}
            {@render tokenListRow(list)}
          {/each}
          {@render addTokenList(ignoreListForm, "Ignore list URL", "Add ignore list", "ignore")}

          <h3 class="tokenlist-heading">Allowed token lists</h3>
          {#each tokenListStore.lists.filter((list) => list.kind !== "ignore") as list (list.url)}
            {@render tokenListRow(list)}
          {/each}
          {@render addTokenList(allowListForm, "Token list URL", "Add")}
        </div>

        <!-- ---------------------------------------------------------------- -->
        <!-- Local Tokens Section                                              -->
        <!-- ---------------------------------------------------------------- -->
        <div class="settings-section">
          <div class="local-tokens-header">
            <div class="settings-section-title settings-section-title-inline">Local Tokens</div>
            <button
              type="button"
              class="local-tokens-toggle-btn"
              aria-pressed={tokenListStore.localTokensEnabled}
              onclick={() => tokenListStore.toggleLocalTokens()}
            >
              {tokenListStore.localTokensEnabled ? "Enabled" : "Disabled"}
            </button>
          </div>

          {#if tokenListStore.localTokens.length === 0}
            <p class="empty-local-tokens">No local tokens saved.</p>
          {:else}
            {#each tokenListStore.localTokens as token (token.address + "_" + token.chainId)}
              <div class="local-token-entry">
                <span class="local-token-symbol">{token.symbol}</span>
                <!-- Full address — NEVER truncated (project convention) -->
                <span class="local-token-address">{token.address}</span>
                <span class="local-token-chain">Chain {token.chainId}</span>
                <button
                  type="button"
                  class="local-token-remove-btn icon-button"
                  aria-label="Remove {token.symbol}"
                  onclick={() => tokenListStore.removeLocalToken(token.address, token.chainId)}
                >
                  ✕
                </button>
              </div>
            {/each}
          {/if}

          <div class="local-tokens-actions">
            <button
              type="button"
              class="action-btn"
              disabled={tokenListStore.localTokens.length === 0}
              onclick={handleExportTokens}
            >
              Export My Tokens
            </button>
            <button type="button" class="action-btn" onclick={handleImportClick}>
              Import My Tokens
            </button>
          </div>

          {#if importError}
            <p class="import-error" role="alert">{importError}</p>
          {/if}
          {#if importSuccess}
            <p class="import-success" role="status">{importSuccess}</p>
          {/if}

          <!-- Hidden file input for import -->
          <input
            type="file"
            accept=".json,application/json"
            aria-label="Import token list file"
            hidden
            bind:this={fileInputEl}
            onchange={handleFileChange}
          />
        </div>

        <!-- ---------------------------------------------------------------- -->
        <!-- MEV Protection Section                                            -->
        <!-- ---------------------------------------------------------------- -->
        <div class="settings-section">
          <div class="settings-section-title">MEV Protection</div>
          <p class="modal-text">
            To protect your swaps from sandwich attacks, configure your wallet to use a private RPC
            endpoint like Flashbots Protect.
          </p>
          <a
            class="flashbots-link"
            href="https://docs.flashbots.net/flashbots-protect/overview"
            target="_blank"
            rel="noopener noreferrer"
          >
            Read Flashbots Protect docs &rarr;
          </a>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .explorer-controls {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .explorer-controls input {
    grid-column: 1 / -1;
    width: 100%;
    min-width: 0;
  }
  .explorer-controls button {
    min-width: 0;
    min-height: 2.75rem;
    padding: 0.5rem;
    font-size: 0.8125rem;
  }
  .modal-overlay {
    position: fixed;
    inset: 0;
    background: var(--modal-overlay, rgba(0, 0, 0, 0.7));
    display: flex;
    justify-content: center;
    align-items: flex-start;
    overflow-y: auto;
    z-index: 1000;
  }

  .modal {
    background: var(--bg-card, #fff);
    border: 4px solid var(--border, #000);
    max-width: 640px;
    width: 100%;
    margin: 2rem auto;
    position: relative;
  }

  .modal-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0.75rem 1rem;
    background: var(--border, #000);
    color: var(--bg, #fff);
  }

  .modal-title {
    font-size: 1rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .modal-close {
    background: transparent;
    color: var(--bg, #fff);
    font-size: 1.5rem;
    cursor: pointer;
    padding: 0 0.25rem;
    line-height: 1;
  }

  .modal-close:hover {
    background: var(--bg-hover, #eee);
    color: var(--text, #000);
  }

  .modal-close:focus {
    outline: 3px solid var(--accent, #0055ff);
  }

  .modal-body {
    padding: 1rem;
  }

  .settings-section {
    margin-bottom: 1.25rem;
    padding-bottom: 1rem;
    border-bottom: 2px solid var(--border, #000);
  }

  .settings-section:last-child {
    margin-bottom: 0;
    padding-bottom: 0;
    border-bottom: none;
  }

  .settings-section-title {
    font-size: 0.75rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: 0.5rem;
    padding-bottom: 0.25rem;
    border-bottom: 1px solid var(--border, #000);
  }

  .tokenlist-heading {
    font-size: 0.875rem;
    margin: 0.75rem 0 0.375rem;
  }

  .last-list-update {
    min-block-size: 1lh;
  }

  .tokenlist-entry {
    --switch-width: 2.75rem;
    --switch-gap: 0.5rem;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    column-gap: var(--switch-gap);
    padding: 0 0.5rem 0.5rem;
    margin-bottom: 0.5rem;
    background: var(--bg-muted, #f0f0f0);
    border: 1px solid var(--border-light, #ddd);
  }

  .tokenlist-entry.error {
    border-color: var(--red, #cc0000);
    box-shadow: inset 3px 0 var(--red, #cc0000);
  }

  .tokenlist-switch {
    position: relative;
    display: grid;
    grid-template-columns: var(--switch-width) minmax(0, 1fr);
    align-items: center;
    gap: var(--switch-gap);
    min-block-size: 44px;
    margin: 0;
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 600;
    letter-spacing: normal;
    text-transform: none;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .tokenlist-switch input {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    inline-size: var(--switch-width);
    block-size: 44px;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .tokenlist-switch-track {
    display: flex;
    align-items: center;
    inline-size: 100%;
    block-size: 24px;
    padding: 2px;
    border: 1px solid var(--text-muted);
    border-radius: 999px;
    background: var(--bg-input);
  }

  .tokenlist-switch-track::after {
    content: "";
    inline-size: 18px;
    block-size: 18px;
    border-radius: 50%;
    background: var(--text-muted);
    translate: 0;
    transition: translate 160ms ease-out;
  }

  .tokenlist-switch input:checked + .tokenlist-switch-track {
    border-color: var(--accent);
    background: var(--accent);
  }

  .tokenlist-switch input:checked + .tokenlist-switch-track::after {
    background: var(--bg-card);
    translate: calc(var(--switch-width) - 24px);
  }

  @media (prefers-reduced-motion: reduce) {
    .tokenlist-switch-track::after {
      transition: none;
    }
  }

  .tokenlist-switch input:focus-visible + .tokenlist-switch-track {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .tokenlist-entry :is(.tokenlist-entry-count, .tokenlist-entry-error, .tokenlist-entry-help) {
    grid-column: 1 / -1;
    min-block-size: 1lh;
    margin: 0 0 0 calc(var(--switch-width) + var(--switch-gap));
    color: var(--text-muted, #666);
    font-size: 0.75rem;
    overflow-wrap: anywhere;
  }

  .tokenlist-entry .tokenlist-entry-error {
    color: var(--red, #cc0000);
    font-weight: 600;
  }

  .tokenlist-remove-btn {
    grid-column: 2;
    grid-row: 1;
    min-inline-size: 44px;
    background: transparent;
    color: var(--text-muted, #666);
    font-size: 0.875rem;
    padding: 0.25rem;
    cursor: pointer;
    line-height: 1;
  }

  .tokenlist-remove-btn:hover {
    color: var(--red, #cc0000);
  }

  .tokenlist-remove-btn:focus {
    outline: 3px solid var(--accent, #0055ff);
  }

  .add-list-row {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  .add-list-input {
    flex: 1;
    min-width: 0;
    padding: 0.4rem 0.5rem;
    font-family: monospace;
    font-size: 0.8rem;
    background: var(--bg-input, #fff);
    color: var(--text, #000);
    border: var(--input-border);
  }

  .add-list-btn {
    padding: 0.4rem 0.75rem;
    font-size: 0.85rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    background: var(--accent, #0055ff);
    color: var(--text-inverse, #fff);
    border: 2px solid var(--accent, #0055ff);
    white-space: nowrap;
  }

  .add-list-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .add-list-btn:focus {
    outline: 3px solid var(--accent, #0055ff);
    outline-offset: 2px;
  }

  .add-list-error {
    font-size: 0.8rem;
    color: var(--red, #cc0000);
    margin-top: 0.25rem;
  }

  .local-tokens-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 0.25rem;
    border-bottom: 1px solid var(--border, #000);
    margin-bottom: 0.5rem;
  }

  .local-tokens-header .settings-section-title {
    margin-bottom: 0;
    padding-bottom: 0;
    border-bottom: none;
  }

  .local-tokens-toggle-btn {
    padding: 0.2rem 0.6rem;
    font-size: 0.75rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    background: var(--bg-muted, #f0f0f0);
    border: 1px solid var(--border, #000);
    color: var(--text, #000);
  }

  .local-tokens-toggle-btn:focus {
    outline: 3px solid var(--accent, #0055ff);
  }

  .empty-local-tokens {
    font-size: 0.85rem;
    color: var(--text-muted, #666);
    font-style: italic;
    margin-bottom: 0.5rem;
  }

  .local-token-entry {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.5rem;
    margin-bottom: 0.5rem;
    background: var(--bg-muted, #f0f0f0);
    border: 1px solid var(--border-light, #ddd);
  }

  .local-token-entry:last-of-type {
    margin-bottom: 0;
  }

  .local-token-symbol {
    font-weight: 700;
    font-size: 0.875rem;
    min-width: 60px;
  }

  .local-token-address {
    font-family: monospace;
    font-size: clamp(0.625rem, 1.25vw, 0.625rem);
    color: var(--text-muted, #666);
    flex: 1;
    word-break: break-all;
  }

  .local-token-chain {
    font-size: 0.625rem;
    font-weight: 600;
    text-transform: uppercase;
    color: var(--text-muted, #666);
    white-space: nowrap;
  }

  .local-token-remove-btn {
    background: transparent;
    color: var(--text-muted, #666);
    font-size: 0.875rem;
    padding: 0.25rem;
    cursor: pointer;
    line-height: 1;
  }

  .local-token-remove-btn:hover {
    color: var(--red, #cc0000);
  }

  .local-token-remove-btn:focus {
    outline: 3px solid var(--accent, #0055ff);
  }

  .local-tokens-actions {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  .action-btn {
    padding: 0.4rem 0.75rem;
    font-size: 0.8rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    background: var(--bg-card, #fff);
    color: var(--text, #000);
    border: 2px solid var(--border, #000);
  }

  .action-btn:hover {
    background: var(--bg-hover, #f0f0f0);
  }

  .action-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .action-btn:focus {
    outline: 3px solid var(--accent, #0055ff);
  }

  .import-error {
    font-size: 0.8rem;
    color: var(--red, #cc0000);
    margin-top: 0.25rem;
  }

  .import-success {
    font-size: 0.8rem;
    color: var(--green, #007700);
    margin-top: 0.25rem;
  }

  .modal-text {
    font-size: 0.875rem;
    line-height: 1.6;
    margin-bottom: 0.75rem;
    color: var(--text, #000);
  }

  .flashbots-link {
    display: inline-block;
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--accent, #0055ff);
    text-decoration: underline;
  }

  .flashbots-link:hover {
    color: var(--accent-hover);
  }

  .flashbots-link:focus {
    outline: 3px solid var(--accent, #0055ff);
  }

  @media (max-width: 424px) {
    .modal {
      margin: 0;
      min-height: 100vh;
    }
  }
</style>
