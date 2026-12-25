<script lang="ts">
  import { dialogFocus } from "../dialog-focus.js";
  import { quoteAgeTime } from "../quote-age.js";
  import { formatQuoteGap } from "../provider-ranking.js";
  import { formatUsd } from "../quote-costs.js";
  import InfoPopover from "./InfoPopover.svelte";
  import QuoteAge from "./QuoteAge.svelte";
  import QuoteContracts from "./QuoteContracts.svelte";
  import QuoteRates from "./QuoteRates.svelte";
  import TokenSymbol from "./TokenSymbol.svelte";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { preferencesStore } from "../stores/preferencesStore.svelte.js";
  import { comparisonStore, type Quote } from "../stores/comparisonStore.svelte.js";

  const data = $derived(transactionStore.swapConfirmation);
  const priceCheck = $derived(data?.quote.defillama_price_check);
  const priceWarning = $derived(
    priceCheck?.worse_than_reference &&
      priceCheck.shortfall_bps >= preferencesStore.defillamaWarningBps
      ? priceCheck
      : null
  );

  const blockedTokens = $derived(data?.quote.blocked_tokens ?? []);
  const hasWarning = $derived(blockedTokens.length > 0 || priceWarning !== null);

  function quoteChange(quote: Quote, originalRaw: string): string {
    const exactOut = quote.mode === "exactOut";
    const original = BigInt(originalRaw);
    if (original === 0n) return "Change from original quote unavailable";

    const refreshed = BigInt(exactOut ? quote.input_amount_raw : quote.output_amount_raw);
    if (refreshed === original) return "0% change from original quote";

    const increased = refreshed > original;
    const change = formatQuoteGap(refreshed, original, {
      tradeValue: quote.trade_value_usd,
      tradeAmount: refreshed,
    });
    return `${exactOut ? "Spend" : "Receive"} ${change} ${increased ? "more" : "less"} than original quote`;
  }

  function handleConfirm(): void {
    transactionStore.confirmSwap();
  }

  function handleCancel(): void {
    transactionStore.cancelSwap();
  }

  function handleBackdropClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) {
      handleCancel();
    }
  }
</script>

{#if data}
  {const quote = $derived(data.quote)}
  {const exactOut = $derived(quote.mode === "exactOut")}
  {const ageTime = $derived(quoteAgeTime(quote, comparisonStore.quoteRequestedAt(quote)))}
  {#snippet progress()}
    <p class="quote-progress" role="status">
      {#if data.refreshing}
        Refreshing approved routes…
      {:else if data.originalAmountRaw !== undefined}
        {quoteChange(quote, data.originalAmountRaw)}
      {/if}
    </p>
  {/snippet}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="modal-backdrop" onclick={handleBackdropClick}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="modal-content"
      role="dialog"
      aria-modal="true"
      aria-labelledby="swap-modal-title"
      aria-describedby={[
        blockedTokens.length > 0 ? "swap-token-warning" : "",
        priceWarning || !priceCheck ? "swap-price-warning" : "",
      ]
        .filter(Boolean)
        .join(" ") || undefined}
      use:dialogFocus={handleCancel}
      tabindex="-1"
    >
      <div class="confirmation-header">
        <h2 id="swap-modal-title">Confirm Swap</h2>
        <button
          type="button"
          class="close-btn icon-button"
          onclick={handleCancel}
          aria-label="Cancel swap"
        >
          ×
        </button>
      </div>

      <div class="route-header">
        <h3>{data.routerName}</h3>
        {#if ageTime !== null}
          <QuoteAge updatedAt={ageTime} label="Swap quote age" />
        {/if}
        <InfoPopover label="Route and contract addresses" hover={false}>
          <QuoteContracts {quote} />
        </InfoPopover>
      </div>

      <div class="confirmation-body">
        {#if blockedTokens.length > 0}
          <div id="swap-token-warning" class="price-warning" role="alert">
            <strong>This swap uses a blocked token</strong>
            {#each blockedTokens as token (token.address)}
              <p>
                {token.blockReason}
                <a href={token.blockSourceUrl} target="_blank" rel="noreferrer">
                  {token.blockSource}
                </a>
                <span class="blocked-address">{token.address}</span>
              </p>
            {/each}
          </div>
        {/if}
        {#if priceWarning}
          <div id="swap-price-warning" class="price-warning" role="alert">
            <strong>Warning: worse price than DeFiLlama</strong>
            <p>
              DeFiLlama values the tokens you receive
              {priceWarning.shortfall_bps === 0
                ? "less than 0.01%"
                : `${(priceWarning.shortfall_bps / 100).toFixed(2)}%`}
              {#if priceWarning.shortfall_usd}
                ({formatUsd(priceWarning.shortfall_usd)})
              {/if}
              below what you pay, before gas.
            </p>
          </div>
        {:else if !priceCheck}
          <p id="swap-price-warning" class="price-unavailable">
            DeFiLlama price check unavailable.
          </p>
        {/if}
        <div class="trade-row">
          <span class="trade-label">{exactOut ? "Estimated spend" : "You sell"}</span>
          <strong class="trade-amount">
            <span>{quote.input_amount}</span>
            <TokenSymbol chainId={quote.chainId} address={quote.from} symbol={quote.from_symbol} />
          </strong>
          {#if exactOut}
            {@render progress()}
            <div class="detail-row">
              <span>Maximum spend</span>
              <strong>{quote.max_input_amount} {quote.from_symbol}</strong>
            </div>
          {/if}
        </div>
        <div class="trade-row">
          <span class="trade-label">
            {exactOut ? "You receive (exact)" : "You receive (estimated)"}
          </span>
          <strong class="trade-amount">
            <span>{quote.output_amount}</span>
            <TokenSymbol chainId={quote.chainId} address={quote.to} symbol={quote.to_symbol} />
          </strong>
          {#if !exactOut}{@render progress()}{/if}
        </div>
        <QuoteRates
          label="Average trade price"
          input={quote.input_amount}
          inputSymbol={quote.from_symbol}
          output={quote.output_amount}
          outputSymbol={quote.to_symbol}
        />
        <div class="detail-row">
          <span>Max slippage</span>
          <strong>{(quote.slippage_bps / 100).toFixed(2)}%</strong>
        </div>
        {#if quote.gas_cost_native && Number(quote.gas_cost_native) > 0}
          <div class="detail-row">
            <span>Estimated gas</span>
            <strong>
              {quote.gas_cost_native}
              {quote.native_currency}
              {#if quote.gas_cost_usd != null}
                · {formatUsd(quote.gas_cost_usd)}{/if}
            </strong>
          </div>
        {/if}
      </div>
      <div class="modal-footer">
        <button type="button" class="trade-button btn-secondary" onclick={handleCancel}>
          Cancel
        </button>
        <button
          type="button"
          class="trade-button btn-primary"
          aria-busy={Boolean(data.refreshing)}
          disabled={data.refreshing}
          onclick={handleConfirm}
        >
          {hasWarning ? "Swap Anyway" : "Confirm Swap"}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    padding: var(--section-gap);
    background: var(--modal-overlay);
    z-index: 1100;
  }
  .modal-content {
    width: min(100%, 30rem);
    max-height: calc(100dvh - 2 * var(--section-gap));
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    gap: var(--section-gap);
    padding: var(--card-inset);
    background: var(--bg-card);
    border: var(--panel-border) solid var(--border-light);
    overflow-wrap: anywhere;
    font-variant-numeric: tabular-nums;
  }
  .confirmation-header,
  .route-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--section-gap);
  }
  .confirmation-header h2 {
    font-size: var(--amount-size);
    line-height: 1.2;
  }
  .close-btn {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    color: var(--text-muted);
    font: 1.5rem/1 system-ui;
  }
  .route-header {
    position: relative;
    padding-inline-start: var(--card-inset);
    background: var(--panel-bg);
    border: var(--panel-border) solid var(--border-light);
  }
  .route-header h3 {
    flex: 1;
    min-width: 0;
    font-size: 1.125rem;
    line-height: 1.2;
  }
  .confirmation-body {
    display: grid;
    align-content: start;
    gap: var(--section-gap);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .price-warning,
  .trade-row {
    display: grid;
    gap: var(--control-gap);
    padding: var(--section-gap) var(--card-inset);
    border: var(--panel-border) solid var(--border-light);
    background: var(--panel-bg);
  }
  .price-warning {
    border-color: var(--warning);
    background: var(--warning-bg);
    font-size: 0.875rem;
  }
  .price-warning strong {
    color: var(--warning);
  }
  .blocked-address {
    display: block;
    font: 0.75rem/1.4 monospace;
  }
  .price-unavailable,
  .quote-progress {
    font-size: 0.8125rem;
    line-height: 1.4;
    text-align: center;
    text-wrap: balance;
  }
  .price-unavailable,
  .trade-label,
  .detail-row > span {
    color: var(--text-muted);
  }
  .trade-row {
    text-align: center;
  }
  .trade-label,
  .detail-row {
    font-size: 0.9375rem;
    line-height: 1.5;
  }
  .trade-amount {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: center;
    column-gap: 0.25em;
    font: 650 var(--amount-size)/1.2 system-ui;
  }
  .trade-amount > span {
    min-width: 0;
  }
  .quote-progress {
    min-height: 1lh;
  }
  .detail-row {
    display: flex;
    justify-content: space-between;
    gap: var(--section-gap);
    align-items: baseline;
    padding-inline: var(--card-inset);
  }
  .trade-row .detail-row {
    padding-inline: 0;
  }
  .detail-row strong {
    text-align: end;
  }
  .modal-footer {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--section-gap);
    padding-block-start: var(--section-gap);
  }
  @media (max-width: 440px) {
    .quote-progress {
      min-height: 2lh;
    }
  }
  @media (max-width: 375px) {
    .detail-row,
    .trade-label {
      font-size: 0.875rem;
    }
  }
</style>
