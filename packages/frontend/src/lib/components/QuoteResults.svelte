<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import QuoteWalletButton from "./QuoteWalletButton.svelte";
  import { isPreviewQuote } from "../quote-preview.js";
  import { comparisonStore } from "../stores/comparisonStore.svelte.js";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import { formStore } from "../stores/formStore.svelte.js";
  import VenueComparison from "./VenueComparison.svelte";
  import QuoteCard from "./QuoteCard.svelte";
  import MissingPriceWarning from "./MissingPriceWarning.svelte";
  import QuoteDetails from "./QuoteDetails.svelte";
  import QuoteSimulation from "./QuoteSimulation.svelte";
  import QuoteCosts from "./QuoteCosts.svelte";
  import QuoteRefresh from "./QuoteRefresh.svelte";
  import DisclosureChevron from "./DisclosureChevron.svelte";
  import PositiveSlippageWarning from "./PositiveSlippageWarning.svelte";
  import { rankProviderQuotes } from "../provider-ranking.js";
  import { positiveSlippageLabel } from "../positive-slippage.js";

  let { watching = false }: { watching?: boolean } = $props();

  const refreshDisabled = $derived(!formStore.canSubmit || transactionStore.busy);
  const providerListId = $props.id();
  const checks = $derived(
    walletStore.isConnected
      ? comparisonStore.walletRoutes.filter(
          (quote) => !comparisonStore.pricedQuotes.includes(quote)
        )
      : []
  );
  const route = $derived(comparisonStore.activeQuote ?? comparisonStore.activeSetup);
  const approvalUpgrade = $derived(comparisonStore.approvalUpgrade?.quote);
  const recommendation = $derived(
    comparisonStore.pricedQuotes.some((quote) => quote.provider === comparisonStore.recommendation)
      ? comparisonStore.recommendation
      : null
  );
  const missingPrice = $derived(
    comparisonStore.activeQuote
      ? !comparisonStore.activeQuote.defillama_price_check
      : comparisonStore.pricedQuotes.length > 0 &&
          comparisonStore.pricedQuotes.every((quote) => !quote.defillama_price_check)
  );

  const recommendedVerified = $derived(
    comparisonStore.pricedQuotes.some(
      (quote) => quote.provider === recommendation && quote.simulation_status === "succeeded"
    )
  );
  const rankingRate = $derived(
    comparisonStore.recommendationBasis === "gas_adjusted"
      ? comparisonStore.gasAdjustedRate
      : undefined
  );
  const providerRanking = $derived(
    rankProviderQuotes(
      comparisonStore.pricedQuotes,
      comparisonStore.mode,
      rankingRate,
      comparisonStore.usdConversion?.native_price_usd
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

  $effect(() => {
    if (comparisonStore.isLoading || comparisonStore.isStale || transactionStore.busy) return;
    const quotes = [...comparisonStore.pricedQuotes];
    untrack(() => transactionStore.refreshRouteAllowances(quotes));
  });

  async function reviewSetup(provider: string): Promise<void> {
    selectProvider(provider);
    await focusRouteActions();
  }

  async function reviewApprovalUpgrade(): Promise<void> {
    if (transactionStore.busy) return;
    comparisonStore.selectApprovalUpgrade();
    await focusRouteActions();
  }

  async function focusRouteActions(): Promise<void> {
    await tick();
    const target = document.getElementById("selected-dex-actions");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }

  function selectProvider(provider: string): void {
    if (transactionStore.busy || comparisonStore.isLoading) return;
    transactionStore.cancelSwap();
    comparisonStore.selectProvider(provider);
  }
</script>

<div class="quote-results" aria-busy={comparisonStore.isLoading}>
  <VenueComparison
    params={comparisonStore.params}
    {watching}
    dex={comparisonStore.hasResults ? dexActions : undefined}
    providers={comparisonStore.hasResults ? providerList : undefined}
    quotes={comparisonStore.pricedQuotes}
    {recommendation}
    selectedProvider={comparisonStore.activeSetup && !comparisonStore.activeQuote
      ? null
      : (comparisonStore.workflowProvider ?? comparisonStore.selectedProvider)}
    gasAdjustedRate={rankingRate}
    nativePriceUsd={comparisonStore.usdConversion?.native_price_usd}
    dexRefreshDisabled={refreshDisabled}
    stale={comparisonStore.venuePricesStale}
    dexRefreshing={comparisonStore.isLoading}
    quoteRequestedAt={(quote) => comparisonStore.quoteRequestedAt(quote)}
  >
    {#snippet dexInfo(close, displayedProvider)}
      {#if comparisonStore.activeQuote}
        {#if comparisonStore.activeQuote.provider !== displayedProvider}
          <strong>Selected route · {comparisonStore.activeQuote.provider}</strong>
        {/if}
        <QuoteDetails
          quote={comparisonStore.activeQuote}
          recommendationBasis={comparisonStore.recommendationBasis}
          {rankingNote}
          {watching}
          {close}
        />
      {/if}
    {/snippet}
    {#snippet dexRefresh(now, ageTime)}
      <QuoteRefresh
        label="Refresh DEX quotes"
        timerLabel="DEX quote age"
        updatedAt={ageTime}
        {now}
        loading={comparisonStore.isLoading}
        disabled={refreshDisabled}
        form="compare-form"
      />
    {/snippet}
    {#snippet dexStatus()}
      <div class="quote-status" role="status" aria-label="Quote loading status">
        {#if comparisonStore.isLoading}
          {comparisonStore.pricedQuotes.length
            ? "Refreshing…"
            : walletStore.isConnected
              ? "Simulating routes…"
              : "Loading provider prices…"}
        {:else if comparisonStore.isStale && !comparisonStore.error}
          Previous quote. Enter a valid trade to refresh.
        {:else if comparisonStore.pricedQuotes.length && !recommendation}
          <span>{comparisonStore.recommendationReason ?? "No verified route"}</span>
        {/if}
      </div>
    {/snippet}
  </VenueComparison>
</div>

{#snippet dexActions(displayedProvider: string | null, actions: Snippet)}
  <div class="quote-body">
    {#if route}
      <QuoteCard
        quote={route}
        {actions}
        showSelected={comparisonStore.activeQuote !== null && route.provider !== displayedProvider}
        refreshing={comparisonStore.isLoading}
      />
    {:else}
      {@render actions()}
      <div class="quote-placeholder" aria-label="Quote result">
        {#if comparisonStore.isLoading}
          <span>
            {walletStore.isConnected
              ? "Waiting for a simulated price…"
              : "Finding your best route…"}
          </span>
        {:else if walletStore.isConnected && walletStore.chainId !== formStore.chainId}
          <span>Switch networks to simulate this trade.</span>
        {:else if walletStore.isConnected && checks.length && !comparisonStore.pricedQuotes.length}
          <QuoteSimulation quote={checks[0]!} />
        {:else}<p class="quote-error" role="alert">
            {comparisonStore.workflowProvider || comparisonStore.selectedProvider
              ? `${comparisonStore.activeProvider} is unavailable for this workflow. Select and review a route to continue.`
              : comparisonStore.pricedQuotes.length
                ? (comparisonStore.recommendationReason ??
                  "No verified route. Review provider prices below.")
                : (comparisonStore.recommendationReason ??
                  "No successful quotes. Review provider failures below.")}
          </p>{/if}
      </div>
    {/if}
  </div>
  {#if missingPrice}
    <MissingPriceWarning />
  {/if}
  {#if comparisonStore.error}<div class="quote-error" role="alert">
      {comparisonStore.error}. Refresh quotes to retry.
    </div>{/if}
  {#if approvalUpgrade && !comparisonStore.error}
    <div class="route-choice">
      <span>
        {comparisonStore.activeQuote ? "Better trade" : "Trade available"} with another approval · {approvalUpgrade.provider}
      </span>
      <button
        class="trade-button"
        type="button"
        disabled={transactionStore.busy || comparisonStore.isLoading || comparisonStore.isStale}
        onclick={reviewApprovalUpgrade}
      >
        Review route needing approval
      </button>
    </div>
  {/if}
  {#if recommendation && (comparisonStore.activeProvider !== recommendation || comparisonStore.routeChoiceRequired)}
    <div class="route-choice">
      {#if recommendation !== displayedProvider}
        <span>
          {recommendedVerified ? "Recommended" : "Best quoted price"}: {recommendation}
        </span>
        <PositiveSlippageWarning provider={recommendation} />
      {/if}
      <button
        class="trade-button"
        type="button"
        disabled={transactionStore.busy || comparisonStore.isLoading}
        onclick={() => selectProvider(recommendation!)}
      >
        {recommendedVerified ? "Use recommended route" : "Show best quoted price"}
      </button>
    </div>
  {/if}
  {#if comparisonStore.workflowProvider && !comparisonStore.comparingApprovedTrades}
    <div class="route-choice">
      <button
        class="trade-button"
        type="button"
        disabled={transactionStore.busy}
        onclick={() => transactionStore.cancelSwap()}
      >
        Cancel route workflow
      </button>
    </div>
  {/if}
{/snippet}

{#snippet providerList(displayedProvider: string | null)}
  <details class="provider-list accordion">
    <summary class="disclosure-summary">
      <span>
        Provider results and failures ({comparisonStore.pricedQuotes.length +
          checks.length +
          comparisonStore.failures.length})
      </span>
      <DisclosureChevron />
    </summary>
    <div class="details-content">
      {#if !watching && !walletStore.isConnected && comparisonStore.pricedQuotes.some(isPreviewQuote)}
        <QuoteWalletButton label="Connect wallet to simulate routes" />
      {/if}
      {#each providerRanking.groups as { simulated, quotes } (simulated)}
        <p>{simulated ? "Simulated routes" : "Quotes without simulation"}</p>
        {#each quotes as quote (quote.provider)}
          {const surplusLabel = $derived(positiveSlippageLabel(quote.provider))}
          {const providerId = $derived(`${providerListId}-${encodeURIComponent(quote.provider)}`)}
          {const descriptionId = $derived(`${providerId}-surplus`)}
          {const best = $derived(quote.provider === providerRanking.bestProvider)}
          {const selected = $derived(comparisonStore.activeProvider === quote.provider)}
          {const titleId = $derived(`${providerId}-title`)}
          <article class={["provider-entry", { selected }]} aria-labelledby={titleId}>
            <header class="provider-header">
              <div class="provider-title">
                {#if best}
                  <span
                    role="img"
                    aria-label={simulated ? "Best simulated route" : "Best quoted price"}
                  >
                    ⭐
                  </span>
                {/if}
                <h3 id={titleId}>{quote.provider}</h3>
                <PositiveSlippageWarning provider={quote.provider} />
              </div>
              <button
                class="select-provider"
                type="button"
                aria-label={`Select ${quote.provider}`}
                aria-describedby={surplusLabel ? descriptionId : undefined}
                disabled={transactionStore.busy || comparisonStore.isLoading}
                aria-pressed={selected}
                onclick={() => selectProvider(quote.provider)}
              >
                {selected ? "Selected" : "Select"}
              </button>
            </header>
            <p class="provider-rank">{providerRanking.labels.get(quote.provider)}</p>
            {#if quote.provider !== displayedProvider}
              <dl class="provider-amounts">
                <div>
                  {#if quote.mode === "exactOut"}
                    <dt>{simulated ? "Simulated sell" : "Sell"}</dt>
                    <dd>{quote.input_amount} {quote.from_symbol}</dd>
                  {:else}
                    <dt>{simulated ? "Simulated buy" : "Buy"}</dt>
                    <dd>{quote.output_amount} {quote.to_symbol}</dd>
                  {/if}
                </div>
              </dl>
            {/if}
            <QuoteCosts {quote} basis={comparisonStore.recommendationBasis} providerCard />
            {#if quote.access_list_comparison}
              <span class="provider-access-list">
                Gas without access list {quote.access_list_comparison.without_access_list_gas}
                · with access list {quote.access_list_comparison.with_access_list_gas}
              </span>
            {:else if quote.access_list_comparison === null}
              <span class="provider-access-list">Access-list comparison unavailable</span>
            {/if}
            <QuoteSimulation {quote} />
            {#if surplusLabel}<span id={descriptionId} hidden>{surplusLabel}</span>{/if}
          </article>
        {/each}
      {/each}
      {#each checks as check (check.provider)}
        <article class="provider-entry" aria-label={check.provider}>
          <h3>{check.provider}</h3>
          <QuoteSimulation quote={check} />
          <QuoteCosts quote={check} basis="none" providerCard />
          {#if check.wallet_setup}
            <button
              class="trade-button"
              type="button"
              disabled={transactionStore.busy || comparisonStore.isLoading}
              onclick={() => reviewSetup(check.provider)}
            >
              Review wallet setup
            </button>
          {/if}
        </article>
      {/each}
      {#each comparisonStore.failures as failure (failure.provider)}
        <details class="provider-failure accordion">
          <summary class="disclosure-summary">
            <span>{failure.provider} — {failure.stage} failed</span>
            <DisclosureChevron />
          </summary>
          <p class="details-content">{failure.error.message}</p>
        </details>
      {/each}
    </div>
  </details>
{/snippet}

<style>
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
    margin-top: var(--section-gap);
  }

  .provider-list {
    margin-top: var(--section-gap);
  }
  .quote-status {
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  .route-choice {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  .route-choice button {
    width: 100%;
  }
  .provider-entry {
    position: relative;
    display: grid;
    gap: var(--control-gap);
    min-width: 0;
    margin-block-end: var(--section-gap);
    padding: var(--control-gap) var(--card-inset) var(--card-inset);
    border: 1px solid var(--border-light);
    background: var(--bg-card);
    overflow-wrap: anywhere;
  }
  .provider-entry.selected {
    border-color: var(--accent);
  }
  .provider-header,
  .provider-title {
    display: flex;
    align-items: center;
    gap: var(--control-gap);
    min-width: 0;
  }
  .provider-title {
    flex: 1;
  }
  .provider-title h3 {
    margin: 0;
    font-size: 1.125rem;
    line-height: 1.25;
  }
  .provider-title > :global(.slippage-warning) {
    position: relative;
    z-index: 1;
  }
  .select-provider {
    flex: none;
    min-width: 4.5rem;
    min-height: 44px;
    padding: 0 0.375rem;
    border: 1px solid var(--accent);
    background: var(--bg-muted);
    color: var(--accent);
    font: inherit;
    font-size: 0.8125rem;
    font-weight: 700;
    letter-spacing: normal;
    text-transform: none;
    cursor: pointer;
  }
  .select-provider:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .select-provider[aria-pressed="true"] {
    background: var(--accent);
    color: var(--text-inverse);
  }
  .select-provider[aria-pressed="true"]:hover:not(:disabled) {
    background: var(--accent-hover);
  }
  .select-provider:disabled {
    border-color: var(--border-light);
    background: var(--bg-muted);
    color: var(--text-muted);
    cursor: default;
  }
  .select-provider::after {
    position: absolute;
    inset: 0;
    content: "";
  }
  .select-provider:focus-visible::after {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .provider-rank,
  .provider-access-list {
    margin: 0;
    font-size: 0.9375rem;
    color: var(--text-muted);
  }
  .provider-amounts {
    display: grid;
    gap: 0.25rem;
    margin: 0;
  }
  .provider-amounts div {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: baseline;
    gap: 0.5rem;
  }
  .provider-amounts dt {
    color: var(--text-muted);
    font-size: 0.8125rem;
  }
  .provider-amounts dd {
    margin: 0;
    font-size: 0.9375rem;
    font-weight: 600;
    text-align: end;
  }
  .quote-error {
    padding: 0.5rem 0;
  }
</style>
