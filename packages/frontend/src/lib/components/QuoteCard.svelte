<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import type { Quote } from "../stores/comparisonStore.svelte.js";
  import QuoteSimulation from "./QuoteSimulation.svelte";
  import TransactionLink from "./TransactionLink.svelte";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import { formatUsd } from "../quote-costs.js";
  import PositiveSlippageWarning from "./PositiveSlippageWarning.svelte";

  let {
    quote,
    actions,
    refreshing = false,
    showSelected = false,
  }: {
    quote: Quote;
    actions?: Snippet;
    refreshing?: boolean;
    showSelected?: boolean;
  } = $props();

  // Transaction state
  // ---------------------------------------------------------------------------

  /** Router name key used in transactionStore status records */
  const routerName = $derived(quote.provider);

  const needsApproval = $derived(Boolean(quote.execution?.approval));
  const canSwap = $derived(Boolean(quote.execution));
  const hasBlockedSelectedToken = $derived.by(() => {
    if (!quote.blocked_tokens?.length) return false;
    const { chainId, from, to } = quote;
    return quote.blocked_tokens.some(
      (token) =>
        token.chainId === chainId &&
        (token.address.toLowerCase() === from.toLowerCase() ||
          token.address.toLowerCase() === to.toLowerCase())
    );
  });
  const validContext = $derived(transactionStore.canStartTrade(quote));
  const walletCheck = $derived(transactionStore.getCheck(quote));
  const approveStatus = $derived(transactionStore.getApproveStatus(quote));
  const swapStatus = $derived(transactionStore.getSwapStatus(quote));
  const swapTransaction = $derived(transactionStore.getSwapTransaction(quote));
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
    if (!busy)
      untrack(() => {
        void transactionStore.refreshChecks(currentQuote);
      });
  });

  function handleApprove(): void {
    void transactionStore.approve(routerName, quote);
  }

  function handleSwap(): void {
    void transactionStore.swap(routerName, quote);
  }

  function handleSetUp(): void {
    void transactionStore.setUpWallet(quote);
  }
</script>

<div class="quote-card" role="group" aria-label="Quote from {quote.provider}">
  {@render actions?.()}
  {#if showSelected}
    <div class="selected-price">
      <span>Selected <strong>{quote.provider}</strong></span>
      <PositiveSlippageWarning provider={quote.provider} />
      <strong>
        {quote.mode === "exactOut" ? quote.input_amount : quote.output_amount}
        {quote.mode === "exactOut" ? quote.from_symbol : quote.to_symbol}
      </strong>
    </div>
  {/if}
  {#if quote.simulation_status !== "succeeded" && (showSelected || walletStore.isConnected)}
    <span class="route-status">Quote only</span>
  {/if}
  {#if walletStore.isConnected}
    <div class="execution-status" id="selected-dex-actions" tabindex="-1">
      {#if quote.wallet_setup}
        <div class="tx-actions">
          <button
            type="button"
            class="trade-button btn-primary tx-btn"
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
              class="trade-button btn-primary tx-btn approve-btn"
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
              class="trade-button btn-primary tx-btn swap-btn"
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
      {:else}<QuoteSimulation {quote} />{/if}
    </div>
  {/if}
</div>

<style>
  .wallet-check {
    min-height: 3em;
    line-height: 1.5;
    font-size: 0.8125rem;
  }

  .selected-price {
    margin-top: var(--section-gap);
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--control-gap);
    font-size: 0.875rem;
  }
  .selected-price > strong {
    margin-inline-start: auto;
  }
  .route-status {
    color: var(--text-muted);
    font-size: 0.8125rem;
  }

  /* Transaction action area */
  .execution-status {
    min-height: calc(44px + 0.5rem);
  }
  .route-status + .execution-status {
    min-height: 4.5rem;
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
