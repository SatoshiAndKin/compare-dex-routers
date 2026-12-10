<script lang="ts">
  import { comparisonStore } from "../stores/comparisonStore.svelte.js";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { autoRefreshStore } from "../stores/autoRefreshStore.svelte.js";
  import { formStore } from "../stores/formStore.svelte.js";
  import VenueComparison from "./VenueComparison.svelte";
  import QuoteCard from "./QuoteCard.svelte";
  import QuoteSimulation from "./QuoteSimulation.svelte";
  import QuoteCosts from "./QuoteCosts.svelte";
  import AutoRefreshIndicator from "./AutoRefreshIndicator.svelte";
  import DisclosureChevron from "./DisclosureChevron.svelte";
  import { positiveSlippageLabel } from "../positive-slippage.js";

  const providerListId = $props.id();
  let routeDetailsOpen = $state(false);

  const recommendedVerified = $derived(
    comparisonStore.quotes.some(
      (quote) =>
        quote.provider === comparisonStore.recommendation && quote.simulation_status === "succeeded"
    )
  );
  const rankingNote = $derived.by(() => {
    const exactOut = comparisonStore.mode === "exactOut";
    if (comparisonStore.recommendationBasis === "gas_adjusted")
      return exactOut
        ? "Ranked by estimated input cost including gas."
        : "Ranked by estimated output value after gas.";
    if (comparisonStore.recommendationBasis === "raw_amount")
      return exactOut
        ? "Ranking by raw input amount (lowest first). Comparable gas costs are unavailable."
        : "Ranking by raw output amount (highest first). Comparable gas costs are unavailable.";
    return "";
  });

  function selectProvider(provider: string): void {
    if (transactionStore.busy || comparisonStore.isLoading) return;
    transactionStore.cancelSwap();
    comparisonStore.selectProvider(provider);
  }
</script>

{#if comparisonStore.hasResults}
  <div class="quote-results" aria-busy={comparisonStore.isLoading}>
    <VenueComparison
      params={comparisonStore.params}
      quotes={comparisonStore.quotes}
      gasAdjustedRate={comparisonStore.gasAdjustedRate}
      stale={comparisonStore.isStale || comparisonStore.isLoading || Boolean(comparisonStore.error)}
      dexExpiresAt={comparisonStore.expiresAt}
      onReviewDex={(potentialElectric) => {
        if (potentialElectric && !transactionStore.busy && !comparisonStore.isLoading) {
          selectProvider("Flashprofits Electric");
          comparisonStore.workflowProvider = "Flashprofits Electric";
          routeDetailsOpen = false;
          return true;
        }
        routeDetailsOpen = true;
        return false;
      }}
    >
      {#snippet dexRefresh()}
        <AutoRefreshIndicator
          label="Refresh DEX quotes"
          timerLabel="DEX auto-refresh"
          loading={comparisonStore.isLoading}
          disabled={!formStore.canSubmit || transactionStore.busy}
          form="compare-form"
        />
      {/snippet}
      {#snippet dexStatus()}
        <div class="quote-status" role="status" aria-label="Quote loading status">
          {#if comparisonStore.isLoading}
            {comparisonStore.quotes.length ? "Refreshing…" : "Loading provider prices…"}
          {:else if comparisonStore.isStale && !comparisonStore.error}
            Previous quote. Enter a valid trade to refresh.
          {:else if autoRefreshStore.errorMessage}
            <span class="refresh-error">{autoRefreshStore.errorMessage}</span>
          {:else if autoRefreshStore.paused}
            Waiting for transaction.
          {:else if comparisonStore.quotes.length && !comparisonStore.recommendation}
            {comparisonStore.recommendationReason ?? "No verified route"}
          {/if}
        </div>
      {/snippet}
      {#snippet dex()}
        <div class="quote-body">
          {#if comparisonStore.activeQuote}
            <QuoteCard
              provider={comparisonStore.activeQuote.provider}
              quote={comparisonStore.activeQuote}
              error={null}
              loading={false}
              refreshing={comparisonStore.isLoading}
              isRecommended={comparisonStore.activeQuote.provider ===
                comparisonStore.recommendation}
              gasPriceGwei={comparisonStore.gasPriceGwei}
              recommendationBasis={comparisonStore.recommendationBasis}
              usdConversion={comparisonStore.usdConversion}
              {rankingNote}
              bind:routeDetailsOpen
            />
          {:else}
            <div class="quote-placeholder" aria-label="Quote result">
              {#if comparisonStore.isLoading}<span>Finding your best route…</span>
              {:else}<p class="quote-error" role="alert">
                  {comparisonStore.workflowProvider || comparisonStore.selectedProvider
                    ? `${comparisonStore.activeProvider} is unavailable for this workflow. Select and review a route to continue.`
                    : comparisonStore.quotes.length
                      ? "No verified route. Review provider prices below."
                      : "No successful quotes. Review provider failures below."}
                </p>{/if}
            </div>
          {/if}
        </div>
        {#if comparisonStore.error}<div class="quote-error" role="alert">
            {comparisonStore.error}. Refresh quotes to retry.
          </div>{/if}
        {#if comparisonStore.recommendation && (comparisonStore.activeProvider !== comparisonStore.recommendation || comparisonStore.routeChoiceRequired)}
          <div class="route-choice">
            <span>
              {recommendedVerified ? "Recommended" : "Best quoted price"}: {comparisonStore.recommendation}
            </span>
            <button
              type="button"
              disabled={transactionStore.busy || comparisonStore.isLoading}
              onclick={() => selectProvider(comparisonStore.recommendation!)}
            >
              {recommendedVerified ? "Use recommended route" : "Show best quoted price"}
            </button>
          </div>
        {/if}
        {#if comparisonStore.workflowProvider}
          <div class="route-choice">
            <span>Selected for approval / swap: {comparisonStore.workflowProvider}</span>
            <button
              type="button"
              disabled={transactionStore.busy}
              onclick={() => transactionStore.cancelSwap()}
            >
              Cancel route workflow
            </button>
          </div>
        {/if}
        <details class="provider-list">
          <summary class="disclosure-summary">
            <span>
              Provider results and failures ({comparisonStore.quotes.length +
                comparisonStore.failures.length})
            </span>
            <DisclosureChevron />
          </summary>
          {#each [true, false] as verified}
            {#if comparisonStore.quotes.some((quote) => (quote.simulation_status === "succeeded") === verified)}
              <p>{verified ? "Simulated routes" : "Quotes without simulation"}</p>
            {/if}
            {#each comparisonStore.quotes.filter((quote) => (quote.simulation_status === "succeeded") === verified) as quote (quote.provider)}
              {@const surplusLabel = positiveSlippageLabel(quote.provider)}
              <button
                type="button"
                aria-label={`Select ${quote.provider}`}
                aria-describedby={surplusLabel ? `${providerListId}-${quote.provider}` : undefined}
                disabled={transactionStore.busy || comparisonStore.isLoading}
                aria-pressed={comparisonStore.activeProvider === quote.provider}
                onclick={() => selectProvider(quote.provider)}
              >
                {quote.provider}{quote.provider === comparisonStore.recommendation
                  ? quote.simulation_status === "succeeded"
                    ? " — Recommended"
                    : " — Best quoted price"
                  : ""}{quote.provider === comparisonStore.activeProvider ? " — Selected" : ""}: {quote.input_amount}
                {quote.from_symbol} → {quote.output_amount}
                {quote.to_symbol}
                {#if surplusLabel}<small id={`${providerListId}-${quote.provider}`}>
                    · {surplusLabel}
                  </small>{/if}
                <QuoteSimulation {quote} />
                <QuoteCosts {quote} basis={comparisonStore.recommendationBasis} />
              </button>
            {/each}
          {/each}
          {#each comparisonStore.failures as failure (failure.provider)}
            <details class="provider-failure">
              <summary class="disclosure-summary">
                <span>{failure.provider} — {failure.stage} failed</span>
                <DisclosureChevron />
              </summary>
              <p>{failure.error.message}</p>
            </details>
          {/each}
        </details>
      {/snippet}
    </VenueComparison>
  </div>
{/if}

<style>
  .quote-body,
  .quote-placeholder {
    min-height: 7rem;
  }
  .quote-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
  .quote-results {
    margin-top: 0.25rem;
    border: 0;
    background: var(--bg-card, #fff);
  }

  .quote-status {
    color: var(--text-muted);
    font-size: 0.75rem;
  }
  .refresh-error {
    color: var(--red, #cc0000);
    font-weight: 600;
  }

  .provider-list {
    padding: 0.5rem 0;
    border-top: 1px solid var(--border-light);
  }
  .route-choice {
    padding: 0.5rem 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  .route-choice button {
    font: inherit;
    color: var(--text);
    background: var(--bg-card);
    border: 0;
    border-bottom: 1px solid var(--border-light);
    padding: 0.5rem;
    cursor: pointer;
  }
  .provider-list button {
    text-transform: none;
    letter-spacing: normal;
    line-height: 1.5;
    font-size: 0.85rem;
    cursor: pointer;
    padding: 0.5rem;
    margin-top: 0.5rem;
    width: 100%;
    text-align: left;
    font: inherit;
    background: var(--bg-card);
    color: var(--text);
    border: 0;
    border-bottom: 1px solid var(--border-light);
  }
  .quote-error {
    padding: 0.5rem 0;
  }
  .provider-failure {
    overflow-wrap: anywhere;
    margin-top: 0.5rem;
  }
</style>
