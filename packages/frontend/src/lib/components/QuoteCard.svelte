<script lang="ts">
  import QuoteWalletButton from "./QuoteWalletButton.svelte";
  import { isPreviewQuote } from "../quote-preview.js";
  /**
   * QuoteCard — displays a single router's quote result.
   * Shows loading skeleton, error state, or full quote details.
   * Includes Approve and Swap transaction buttons when a quote is available.
   */
  import { untrack } from "svelte";
  import type { Quote, QuoteResponse } from "../stores/comparisonStore.svelte.js";
  import QuoteDetails from "./QuoteDetails.svelte";
  import QuoteSimulation from "./QuoteSimulation.svelte";
  import QuoteCosts from "./QuoteCosts.svelte";
  import TransactionLink from "./TransactionLink.svelte";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import InfoPopover from "./InfoPopover.svelte";
  import { formatUsd } from "../quote-costs.js";
  import PositiveSlippageWarning from "./PositiveSlippageWarning.svelte";

  interface Props {
    provider: string;
    quote?: Quote | null;
    error?: string | null;
    loading?: boolean;
    refreshing?: boolean;
    isRecommended?: boolean;
    showProvider?: boolean;
    gasPriceGwei?: string | null;
    recommendationBasis?: QuoteResponse["recommendation_basis"];
    usdConversion?: QuoteResponse["usd_conversion"];
    rankingNote?: string;
    routeDetailsOpen?: boolean;
    watching?: boolean;
  }

  let {
    provider,
    quote = null,
    error = null,
    loading = false,
    refreshing = false,
    isRecommended = false,
    showProvider = true,
    gasPriceGwei = null,
    recommendationBasis = "none",
    usdConversion = null,
    rankingNote = "",
    watching = false,
    routeDetailsOpen = $bindable(false),
  }: Props = $props();

  const providerName = $derived(quote?.provider ?? provider);

  // ---------------------------------------------------------------------------
  // Transaction state
  // ---------------------------------------------------------------------------

  /** Router name key used in transactionStore status records */
  const routerName = $derived(provider);

  const needsApproval = $derived(Boolean(quote?.execution?.approval));
  const canSwap = $derived(Boolean(quote?.execution));
  const hasBlockedSelectedToken = $derived.by(() => {
    if (!quote?.blocked_tokens?.length) return false;
    const { chainId, from, to } = quote;
    return quote.blocked_tokens.some(
      (token) =>
        token.chainId === chainId &&
        (token.address.toLowerCase() === from.toLowerCase() ||
          token.address.toLowerCase() === to.toLowerCase())
    );
  });
  const validContext = $derived(quote !== null && transactionStore.canStartTrade(quote));
  const walletCheck = $derived(quote ? transactionStore.getCheck(quote) : null);
  const approveStatus = $derived(quote ? transactionStore.getApproveStatus(quote) : "idle");
  const swapStatus = $derived(quote ? transactionStore.getSwapStatus(quote) : "idle");
  const swapTransaction = $derived(quote ? transactionStore.getSwapTransaction(quote) : null);
  const approvePending = $derived(approveStatus === "pending");
  const swapPending = $derived(swapStatus === "pending");
  const approveConfirmed = $derived(approveStatus === "confirmed");
  const swapReady = $derived(
    (walletCheck?.status === "ready" && (!needsApproval || approveConfirmed)) ||
      walletCheck?.approvedAlternative === true
  );
  const approving = $derived(transactionStore.tradeProgress?.action === "approve");
  const swapping = $derived(transactionStore.tradeProgress?.action === "swap");
  const waitingForQuote = $derived(refreshing && !validContext);

  $effect(() => {
    const currentQuote = quote;
    const account = walletStore.address;
    const chainId = walletStore.chainId;
    const busy = transactionStore.busy;
    void account;
    void chainId;
    if (currentQuote && !busy)
      untrack(() => {
        void transactionStore.refreshChecks(currentQuote);
      });
  });

  function handleApprove(): void {
    if (!quote) return;
    void transactionStore.approve(routerName, quote);
  }

  function handleSwap(): void {
    if (!quote) return;
    void transactionStore.swap(routerName, quote);
  }

  function handleSetUp(): void {
    if (quote) void transactionStore.setUpWallet(quote);
  }
</script>

<div
  class="quote-card"
  role="group"
  aria-label="Quote from {providerName}"
  class:winner={isRecommended}
  class:alternative={!isRecommended && !loading && !error}
>
  {#if loading}
    <!-- Loading skeleton -->
    <div class="quote-loading" aria-busy="true" aria-label="Loading {provider} quote...">
      <div class="loading-badge">Loading...</div>
      <div class="loading-amount"></div>
      <div class="loading-provider">Querying {provider}...</div>
    </div>
  {:else if error}
    <!-- Error state -->
    <div class="quote-error" role="alert">
      <div class="provider-label">{provider}</div>
      <div class="error-message">{error}</div>
    </div>
  {:else if quote}
    <!-- Quote result -->
    <div class="quote-result">
      <div class="route-header">
        <div class="route-info">
          {#if showProvider}
            <strong>{providerName}</strong>
            <PositiveSlippageWarning provider={providerName} />
          {/if}
          {#if quote.simulation_status !== "succeeded"}
            <span class="route-status">Quote only</span>
          {:else if isRecommended}
            <span class="route-status recommended">Recommended</span>
          {/if}
        </div>
        <InfoPopover label="Selected route details">
          {#snippet children(closeAndFocusTrigger)}
            {#if rankingNote}<span>{rankingNote}</span>{/if}
            <QuoteSimulation {quote} />
            <QuoteCosts {quote} basis={recommendationBasis} />
            {#if !watching && !walletStore.isConnected && isPreviewQuote(quote)}
              <QuoteWalletButton
                label="Connect wallet to simulate"
                beforeOpen={closeAndFocusTrigger}
              />
            {/if}
          {/snippet}
        </InfoPopover>
      </div>
      <!-- Expandable details -->
      <QuoteDetails
        {quote}
        {gasPriceGwei}
        {recommendationBasis}
        {usdConversion}
        {watching}
        bind:open={routeDetailsOpen}
      />

      {#if walletStore.isConnected}
        <div class="execution-status" id="selected-dex-actions" tabindex="-1">
          {#if quote.wallet_setup}
            <div class="tx-actions">
              <button
                type="button"
                class="tx-btn"
                disabled={transactionStore.busy || !transactionStore.canSetUp(quote)}
                onclick={handleSetUp}
              >
                {quote.wallet_setup.contract.kind === "permit2"
                  ? "Set up Permit2"
                  : "Deploy and set up Flashprofits"}
              </button>
            </div>
            <p class="wallet-check">
              {quote.wallet_setup.contract.kind === "shared"
                ? `Next: deploy the ${quote.wallet_setup.contract.label}. Your wallet pays gas.`
                : quote.wallet_setup.contract.kind === "permit2"
                  ? quote.wallet_setup.contract.step === "reset"
                    ? "Next: reset the token allowance for Permit2."
                    : quote.wallet_setup.contract.step === "token"
                      ? "Next: approve the input token for Permit2."
                      : "Next: authorize the Uniswap router for this amount."
                  : "Next: create your wallet executor. Your wallet pays gas."}
              {#if quote.setup_gas_cost_native != null}
                {quote.gas_cost_native === null ? "Next step gas estimate:" : "Setup gas estimate:"}
                {quote.setup_gas_cost_native}
                {quote.native_currency}{quote.setup_gas_cost_usd == null
                  ? ""
                  : ` (≈${formatUsd(quote.setup_gas_cost_usd)})`}.
              {/if}
            </p>
          {:else if quote.wallet_setup_error}
            <p role="status">{quote.wallet_setup_error}</p>
          {/if}
          {#if needsApproval || canSwap}
            <div class="tx-actions">
              {#if needsApproval}
                <button
                  type="button"
                  class="tx-btn approve-btn"
                  class:confirmed={approveConfirmed}
                  disabled={transactionStore.busy ||
                    !validContext ||
                    walletCheck?.status !== "approval" ||
                    approvePending ||
                    approveConfirmed}
                  aria-label={approving
                    ? undefined
                    : approveConfirmed
                      ? "Already approved"
                      : "Approve token spending"}
                  aria-busy={approving || waitingForQuote}
                  onclick={handleApprove}
                >
                  {#if approving || waitingForQuote}
                    <span class="quote-refresh-spinner" aria-hidden="true"></span>
                  {/if}
                  {#if approving}
                    {approvePending ? "Approving…" : "Preparing…"}
                  {:else if approveConfirmed}
                    Approved ✓
                  {:else}
                    Approve
                  {/if}
                </button>
              {/if}

              {#if canSwap}
                <button
                  type="button"
                  class="tx-btn swap-btn"
                  class:blocked-token={hasBlockedSelectedToken}
                  disabled={transactionStore.busy || !validContext || !swapReady || swapPending}
                  aria-label={swapping || hasBlockedSelectedToken ? undefined : "Execute swap"}
                  aria-busy={swapping || waitingForQuote}
                  onclick={handleSwap}
                >
                  {#if swapping || waitingForQuote}
                    <span class="quote-refresh-spinner" aria-hidden="true"></span>
                  {/if}
                  {#if swapping}
                    {swapPending ? "Swapping…" : "Preparing…"}
                  {:else if hasBlockedSelectedToken}
                    Swap possibly malicious token
                  {:else}
                    Swap
                  {/if}
                </button>
              {/if}

              <!-- Transaction status indicator -->
              {#if approveStatus === "failed"}
                <span class="tx-status error" role="alert">Approve failed</span>
              {:else if swapStatus === "confirmed"}
                <div class="tx-status success" role="status">
                  Swap confirmed ✓
                  {#if swapTransaction}<TransactionLink transaction={swapTransaction} />{/if}
                </div>
              {:else if swapStatus === "failed"}
                <span class="tx-status error" role="alert">Swap failed</span>
              {/if}
            </div>
          {/if}
          {#if quote.execution}<p class="wallet-check" role="status">
              {transactionStore.tradeProgress?.message ?? walletCheck?.message ?? ""}
            </p>
          {:else}<QuoteSimulation {quote} balanceOnly />{/if}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .route-header {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-inline: calc(var(--card-inset) + var(--panel-border));
  }

  .route-header > :global(.info-control) > :global(.info-trigger) {
    padding-inline-end: 1rem;
  }
  .route-info {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.375rem;
    font-size: 0.875rem;
  }
  .wallet-check {
    min-height: 3em;
    line-height: 1.5;
    font-size: 0.8125rem;
  }

  .quote-card {
    border: 0;
  }

  .quote-card.winner {
    border: 0;
  }

  .quote-card.alternative {
    border: 0;
  }

  /* Loading state */
  .quote-loading {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .loading-badge {
    display: inline-block;
    padding: 0.125rem 0.5rem;
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    background: var(--bg-muted, #f0f0f0);
    color: var(--text-muted, #666);
    border: 1px solid var(--border-light, #e0e0e0);
  }

  .loading-amount {
    height: 1.5rem;
    background: var(--bg-muted, #f0f0f0);
    width: 60%;
    animation: pulse 1.2s ease-in-out infinite;
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.4;
    }
  }

  .loading-provider {
    font-size: 0.875rem;
    color: var(--text-muted, #666);
    font-style: italic;
  }

  /* Error state */
  .quote-error {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .error-message {
    font-size: 0.875rem;
    color: var(--red, #cc0000);
    background: var(--bg-muted, #f0f0f0);
    border: 1px solid var(--red, #cc0000);
    border-left: 4px solid var(--red, #cc0000);
    padding: 0.5rem 0.75rem;
    word-break: break-word;
  }

  /* Quote result */
  .quote-result {
    display: flex;
    flex-direction: column;
    gap: var(--section-gap);
  }

  .route-status {
    font-size: 0.9375rem;
    color: var(--text-muted);
  }

  .route-status.recommended {
    color: var(--success-text);
  }

  .provider-label {
    font-size: 0.75rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted, #666);
  }

  /* Transaction action area */
  .execution-status {
    min-height: calc(44px + 0.5rem);
  }

  .tx-actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-top: 0.5rem;
    padding-top: 0;
    border-top: 0;
  }

  .tx-btn {
    flex: 1;
    min-height: 44px;
    padding: 0.35rem 0.9rem;
    font-size: 0.85rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    border: 2px solid var(--accent, #0055ff);
    background: var(--accent, #0055ff);
    color: var(--text-inverse, #fff);
    transition: background 0.1s;
  }

  .approve-btn,
  .swap-btn {
    position: relative;
    padding-inline: 1.75rem;
  }

  .quote-refresh-spinner {
    position: absolute;
    inset-inline-start: 0.625rem;
    inset-block: 0;
    margin-block: auto;
    width: 0.875rem;
    height: 0.875rem;
    box-sizing: border-box;
    border: 2px solid currentColor;
    border-inline-end-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .tx-btn:hover:not(:disabled) {
    background: var(--accent-hover, #0046cc);
    border-color: var(--accent-hover, #0046cc);
  }

  .tx-btn:focus {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: 2px;
  }

  .tx-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .swap-btn.blocked-token {
    --accent: var(--red);
    --accent-hover: color-mix(in srgb, var(--red), var(--text-inverse) 10%);
  }

  .approve-btn.confirmed {
    color: #fff;
    background: var(--green, #007700);
    border-color: var(--success-text, #007700);
  }

  .tx-status {
    font-size: 0.78rem;
    font-weight: 600;
  }

  .tx-status.success {
    color: var(--success-text, #007700);
  }

  .tx-status.error {
    color: var(--red, #cc0000);
  }
</style>
