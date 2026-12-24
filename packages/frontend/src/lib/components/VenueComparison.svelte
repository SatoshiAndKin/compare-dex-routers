<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import { formatUnits, parseUnits } from "viem";
  import { isRateLimited, RATE_LIMIT_MESSAGE } from "../rate-limit.js";
  import { apiClient } from "../api.js";
  import type { components } from "../../generated/api-types.js";
  import type { CompareParams, Quote, QuoteResponse } from "../stores/comparisonStore.svelte.js";
  import { preferencesStore } from "../stores/preferencesStore.svelte.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import { settingsStore } from "../stores/settingsStore.svelte.js";
  import { formatQuoteRates } from "../quote-rates.js";
  import { formatQuoteGap } from "../provider-ranking.js";
  import QuoteWalletButton from "./QuoteWalletButton.svelte";
  import QuoteRefresh from "./QuoteRefresh.svelte";
  import InfoPopover from "./InfoPopover.svelte";
  import SlippagePresets from "./SlippagePresets.svelte";
  import AmountCopy from "./AmountCopy.svelte";
  import TokenSymbol from "./TokenSymbol.svelte";
  import PositiveSlippageWarning from "./PositiveSlippageWarning.svelte";

  let {
    params,
    slippageBps,
    quotes,
    gasAdjustedRate,
    nativePriceUsd,
    dexRefreshDisabled = false,
    stale,
    dexRefreshing = false,
    watching = false,
    quoteRequestedAt,
    dexRefresh,
    dexStatus,
    dex,
    onReviewDex,
  }: {
    params: CompareParams | null;
    slippageBps?: number;
    quotes: Quote[];
    gasAdjustedRate?: QuoteResponse["gas_adjusted_rate"];
    nativePriceUsd?: string;
    dexRefreshDisabled?: boolean;
    stale: boolean;
    dexRefreshing?: boolean;
    watching?: boolean;
    quoteRequestedAt?: (quote: Quote) => number | null;
    dexRefresh?: Snippet<[number, number | null]>;
    dexStatus?: Snippet;
    dex?: Snippet<[string | null]>;
    onReviewDex?: (setupProvider?: string) => boolean;
  } = $props();
  type ReadyEstimate = Extract<components["schemas"]["CoinbaseEstimate"], { status: "ready" }>;
  let estimate = $state<{ key: string; data: ReadyEstimate } | null>(null);
  const result = $derived(estimate?.data ?? null);
  let lastTrade = "";
  let error = $state("");
  let loading = $state(false);
  let copyRequest = 0;
  let copiedMarket = $state<{ id: string; message: string } | null>(null);
  let revision = $state(0);
  let now = $state(Date.now());
  let overview = $state<HTMLDivElement | null>(null);
  let overviewHeight = $state(0);
  let selectedRoute = $state<HTMLElement | null>(null);
  let lastDexQuote = $state.raw<Quote | null>(null);
  const coinbaseAged = $derived(result !== null && now >= Date.parse(result.expires_at));
  const overviewPending = $derived(stale || dexRefreshing || loading);

  async function copyMarket(id: string): Promise<void> {
    const request = ++copyRequest;
    let message = "Copied. Paste in Advanced search.";
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      message = "Copy failed. Type the pair in Advanced search.";
    }
    if (request === copyRequest) copiedMarket = { id, message };
  }

  async function reviewDex(event: MouseEvent): Promise<void> {
    event.preventDefault();
    const showActions = onReviewDex?.(
      adjustedDexAmount === null && bestDex?.wallet_setup ? bestDex.provider : undefined
    );
    await tick();
    const target =
      (showActions && selectedRoute?.querySelector<HTMLElement>("#selected-dex-actions")) ||
      selectedRoute;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }

  // Save settled geometry. A refresh must not move the wallet controls below it.
  $effect(() => {
    if (!overviewPending && overview)
      untrack(() => {
        overviewHeight = overview?.getBoundingClientRect().height ?? 0;
      });
  });

  $effect(() => {
    const timer = setInterval(() => {
      now = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });

  const coinbaseQuery = $derived(
    params && {
      chainId: params.chainId,
      from: params.from,
      to: params.to,
      amount: params.amount,
      mode: params.mode,
    }
  );
  const coinbaseTrade = $derived(JSON.stringify(coinbaseQuery));
  const coinbaseKey = $derived(
    JSON.stringify([coinbaseTrade, preferencesStore.coinbaseTakerFeePercent])
  );

  $effect(() => {
    const trade = coinbaseTrade;
    const assumedFee = preferencesStore.coinbaseTakerFeePercent;
    const key = coinbaseKey;
    void revision;
    const query = untrack(() => coinbaseQuery);
    if (trade !== lastTrade) {
      estimate = null;
      error = "";
      copyRequest++;
      copiedMarket = null;
    }
    lastTrade = trade;
    loading = Boolean(query);
    if (!query) return;
    if (isRateLimited()) {
      loading = false;
      error = RATE_LIMIT_MESSAGE;
      return;
    }
    const controller = new AbortController();
    void apiClient
      .GET("/coinbase-estimate", {
        params: {
          query: {
            ...query,
            ...(assumedFee === "" ? {} : { takerFeePercent: assumedFee }),
          },
        },
        signal: controller.signal,
      })
      .then(({ data, error: responseError, response }) => {
        if (controller.signal.aborted) return;
        if (response?.status === 429) error = RATE_LIMIT_MESSAGE;
        else if (responseError || !data)
          error = responseError?.error ?? "Coinbase estimate unavailable.";
        else if (data.status === "unavailable") error = data.reason;
        else {
          estimate = { key, data };
          error = "";
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) error = "Coinbase estimate unavailable.";
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          now = Date.now();
          loading = false;
        }
      });
    return () => controller.abort();
  });

  const exactOut = $derived(params?.mode === "exactOut");
  const amountField = $derived(exactOut ? "input_amount_raw" : "output_amount_raw");

  function comparePrices(left: bigint, right: bigint): number {
    if (left === right) return 0;
    return (exactOut ? left < right : left > right) ? -1 : 1;
  }

  const matchingDex = $derived.by(() => {
    const trade = params;
    if (!trade) return [];
    return quotes.filter(
      (quote) =>
        quote.simulation_status !== "failed" &&
        quote.chainId === trade.chainId &&
        quote.from.toLowerCase() === trade.from.toLowerCase() &&
        quote.to.toLowerCase() === trade.to.toLowerCase() &&
        quote.mode === trade.mode &&
        quote.amount === trade.amount
    );
  });

  const rankedDex = $derived.by(() => {
    const nativePerToken = BigInt(gasAdjustedRate?.native_raw_per_token ?? "1");
    const tokenUnit = 10n ** BigInt(gasAdjustedRate?.token_decimals ?? 0);
    // Use the same unrounded integer scale as the API recommendation.
    const ranked = matchingDex
      .flatMap((quote) => {
        const rawAmount = BigInt(quote[amountField]);
        if (rawAmount <= 0n) return [];
        const value = rawAmount * nativePerToken;
        const gas =
          gasAdjustedRate &&
          quote.simulation_status === "succeeded" &&
          quote.gas_cost_native !== null
            ? parseUnits(quote.gas_cost_native, gasAdjustedRate.native_decimals) * tokenUnit
            : null;
        return [
          {
            quote,
            amount: exactOut ? value + (gas ?? 0n) : value - (gas ?? 0n),
            provider: quote.provider,
            gasKnown: gas !== null,
          },
        ];
      })
      .sort((left, right) => comparePrices(left.amount, right.amount));
    // A watched account's after-gas comparison needs routes that simulated successfully.
    return watching && ranked.some((route) => route.gasKnown)
      ? ranked.filter((route) => route.gasKnown)
      : ranked;
  });
  const bestDex = $derived(rankedDex[0]?.quote ?? null);
  const dexIncludesGas = $derived(rankedDex.some((route) => route.gasKnown));
  $effect(() => {
    if (bestDex) lastDexQuote = bestDex;
  });
  const quoteForDexAge = $derived(
    bestDex ?? (lastDexQuote && quotes.includes(lastDexQuote) ? lastDexQuote : null)
  );
  const dexBlock = $derived(quoteForDexAge?.quote_block);
  const dexRequestTime = $derived(
    quoteForDexAge ? (quoteRequestedAt?.(quoteForDexAge) ?? null) : null
  );
  const dexAgeTime = $derived(dexBlock ? dexBlock.timestamp * 1000 : dexRequestTime);
  const adjustedDexAmount = $derived(
    gasAdjustedRate && rankedDex[0]?.gasKnown
      ? formatUnits(
          rankedDex[0].amount / BigInt(gasAdjustedRate.native_raw_per_token),
          gasAdjustedRate.token_decimals
        )
      : null
  );

  const needsGasEstimate = $derived(
    bestDex && adjustedDexAmount === null && !watching && !walletStore.isConnected
  );

  const comparison = $derived.by(() => {
    const [dex, nextDex] = stale ? [] : rankedDex;

    const coinbaseDecimals = exactOut ? result?.input_decimals : result?.output_decimals;
    const coinbaseAmount =
      result &&
      estimate?.key === coinbaseKey &&
      !error &&
      (!gasAdjustedRate || coinbaseDecimals === gasAdjustedRate.token_decimals)
        ? BigInt(result[amountField]) * BigInt(gasAdjustedRate?.native_raw_per_token ?? "1")
        : 0n;
    const coinbase =
      coinbaseAmount > 0n ? { amount: coinbaseAmount, provider: "Coinbase", gasKnown: true } : null;
    if (!dex)
      return coinbase
        ? {
            winner: "coinbase",
            provisional: false,
            label: "Best available quote",
            differences: { dex: "", coinbase: "" },
          }
        : null;

    // Coinbase has no trade USD field. Use the DEX quote to price the same token.
    function gap(amount: bigint, baseline: bigint, reference: typeof dex) {
      return formatQuoteGap(amount, baseline, {
        tradeValue: reference.quote.trade_value_usd,
        tradeAmount: reference.amount,
        rate: dex.gasKnown || reference.gasKnown ? gasAdjustedRate : undefined,
        nativePrice: nativePriceUsd,
      });
    }
    const shortfall = exactOut ? "higher cost" : "less value";
    if (coinbase) {
      const order = comparePrices(coinbase.amount, dex.amount);
      if (order === 0)
        return {
          winner: "tie",
          provisional: !dex.gasKnown,
          label: "Tied quoted price",
          differences: { dex: "", coinbase: "" },
        };
      if (order < 0)
        return {
          winner: "coinbase",
          provisional: false,
          label: "Better quoted price",
          differences: {
            dex: `${gap(dex.amount, coinbase.amount, dex)} ${shortfall} vs Coinbase`,
            coinbase: "",
          },
        };
    }

    const runnerUp =
      !coinbase || (nextDex && comparePrices(nextDex.amount, coinbase.amount) <= 0)
        ? nextDex
        : coinbase;
    const lead =
      runnerUp && runnerUp.amount > 0n && runnerUp.amount !== dex.amount
        ? `${gap(dex.amount, runnerUp.amount, runnerUp === nextDex ? nextDex : dex)} ${exactOut ? "lower cost" : "more value"} vs ${runnerUp.provider}${dex.gasKnown && !runnerUp.gasKnown ? " (gas unknown)" : ""}`
        : "";
    return {
      winner: "dex",
      provisional: !dex.gasKnown,
      label: coinbase ? "Better quoted price" : "Best available quote",
      differences: {
        dex: lead,
        coinbase: coinbase ? `${gap(coinbase.amount, dex.amount, dex)} ${shortfall}` : "",
      },
    };
  });
</script>

{#snippet winnerStar(label: string, provisional: boolean)}
  <span role="img" aria-label={provisional ? `Potential ${label.toLowerCase()}` : label}> ⭐ </span>
{/snippet}

{#snippet quoteRates(
  label: string,
  input: string,
  inputSymbol: string,
  output: string,
  outputSymbol: string,
  provider?: string
)}
  {@const rates = formatQuoteRates(input, inputSymbol, output, outputSymbol)}
  {#if rates || provider}
    <div role="group" aria-label={label} class="quote-rates">
      {#if rates}
        <span class="row-label">Rate</span>
        <div class="rate-values">
          {#each rates as rate}<span>{rate}</span>{/each}
        </div>
      {/if}
      {#if provider}
        <div class={["dex-comparison", result && rankedDex.length > 1 && "multiple"]}>
          <PositiveSlippageWarning {provider} />
          {#if comparison?.differences.dex}
            <span>{comparison.differences.dex}</span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet amount(
  value: string,
  symbol: string,
  pair: Pick<CompareParams, "chainId" | "from" | "to">,
  difference?: string
)}
  <div class="amounts">
    <strong aria-label={exactOut ? "Sell amount" : "Buy amount"}>
      <span>{value}</span>
      <TokenSymbol chainId={pair.chainId} address={exactOut ? pair.from : pair.to} {symbol} />
    </strong>
    <AmountCopy {value} label={exactOut ? "Copy sell amount" : "Copy buy amount"} />
    {#if difference !== undefined}
      <div class="price-difference">{difference}</div>
    {/if}
  </div>
{/snippet}

<div
  class="venue-overview"
  bind:this={overview}
  style:min-height={overviewPending ? `${overviewHeight}px` : undefined}
>
  {#if params || dex || slippageBps !== undefined}
    <div class="venue-grid">
      <section aria-label="DEX router quotes" class="venue-card">
        <header
          class={["venue-heading", "dex-heading", slippageBps !== undefined && "has-slippage"]}
        >
          <h3 class="venue-title">
            <span>{quoteForDexAge?.provider ?? "Best quote"}</span>
            {#if comparison?.winner === "dex" || comparison?.winner === "tie"}
              {@render winnerStar(comparison.label, comparison.provisional)}
            {/if}
          </h3>
          {@render dexRefresh?.(now, dexAgeTime)}
          <InfoPopover label="About DEX prices">
            {#if dexIncludesGas}
              <strong>DEX comparison includes gas where available</strong>
              <span>
                Gas estimates cover the swap and required approvals. Other routes use their quoted
                price.
              </span>
            {:else}
              <strong>DEX comparison excludes gas</strong>
              <span>
                {walletStore.isConnected || watching
                  ? "Gas estimates are unavailable for these quotes."
                  : "Connect your wallet to get gas estimates when available."}
              </span>
            {/if}
            <span>The swap recommendation gives priority to simulated routes.</span>
            {#if dexBlock}
              <span>
                {dexBlock.source === "provider"
                  ? `Quote age uses pricing block ${dexBlock.number}.`
                  : `Quote age uses reference block ${dexBlock.number}, observed when the comparison started.`}
              </span>
            {:else if dexRequestTime !== null}
              <span>
                Quote age uses the request time because the block timestamp is unavailable.
              </span>
            {/if}
          </InfoPopover>
          {#if slippageBps !== undefined}<SlippagePresets />{/if}
        </header>
        {#if bestDex}
          {@render amount(
            exactOut ? bestDex.input_amount : bestDex.output_amount,
            exactOut ? bestDex.from_symbol : bestDex.to_symbol,
            bestDex
          )}
        {/if}
        {#if slippageBps !== undefined}
          <dl class="slippage-field">
            <dt class="row-label">Max slippage</dt>
            <dd>{(slippageBps / 100).toFixed(2)}%</dd>
          </dl>
        {/if}
        {#if bestDex}
          {@render quoteRates(
            "DEX average trade price",
            bestDex.input_amount,
            bestDex.from_symbol,
            bestDex.output_amount,
            bestDex.to_symbol,
            bestDex.provider
          )}
          {#if !needsGasEstimate}
            <div class="venue-row">
              <span class="row-label">{exactOut ? "Cost with gas" : "Value after gas"}</span>
              {#if adjustedDexAmount !== null}
                <span>
                  ≈ {adjustedDexAmount}
                  {exactOut ? bestDex.from_symbol : bestDex.to_symbol}
                </span>
              {:else if watching}
                <span class="venue-status">{dexRefreshing ? "Estimating…" : "Unavailable"}</span>
              {:else if walletStore.isConnected}
                <button
                  type="submit"
                  form="compare-form"
                  aria-label="Refresh quotes for gas estimates"
                  disabled={dexRefreshing || dexRefreshDisabled}
                >
                  Refresh quotes
                </button>
              {/if}
            </div>
          {/if}
        {:else if params || dex}
          <p class="venue-status">{stale ? "Previous DEX quotes" : "No matching DEX price"}</p>
        {/if}
        <div class={["dex-actions", needsGasEstimate && "gas-action"]}>
          {#if bestDex && dex}<a class="trade-link" href="#selected-dex-route" onclick={reviewDex}>
              Review DEX route ↓
            </a>{/if}
          {#if needsGasEstimate}
            <QuoteWalletButton
              label="Connect wallet for gas"
              ariaLabel="Connect wallet for gas estimates"
            />
          {/if}
          {@render dexStatus?.()}
        </div>
      </section>
      {#if params}
        <section aria-label="Coinbase Advanced estimate" class="venue-card coinbase-estimate">
          <header class="venue-heading">
            <h3 class="venue-title">Coinbase Advanced</h3>
            <QuoteRefresh
              label="Refresh estimate"
              timerLabel="Coinbase estimate age"
              updatedAt={result ? Date.parse(result.as_of) : null}
              {now}
              {loading}
              onRefresh={() => revision++}
            />
            <span class="winner-slot">
              {#if comparison?.winner === "coinbase" || comparison?.winner === "tie"}
                {@render winnerStar(comparison.label, comparison.provisional)}
              {/if}
            </span>
            <InfoPopover label="About the Coinbase estimate">
              <strong>Mobile trading not verified</strong>
              <span>
                Coinbase Advanced is part of the Coinbase iPhone and Android app.
                {#if result}
                  This order book does not confirm that your account can {result.side === "BUY"
                    ? "buy"
                    : "sell"}
                  {result.side === "BUY" ? result.output_symbol : result.input_symbol} in the {result.product_id}
                  market.
                {/if}
                Check availability in your app before moving funds.
              </span>
              <a
                href="https://help.coinbase.com/en/pro/managing-my-account/account-information/transitioning-to-advanced-trade"
                target="_blank"
                rel="noopener noreferrer"
              >
                About Advanced in the Coinbase app ↗
              </a>
              {#if result}
                <span>
                  {result.fee_percent === null
                    ? "This estimate excludes trading fees."
                    : `Includes an assumed ${result.fee_percent}% fee (${result.fee_amount} ${result.fee_symbol}).`}
                </span>
                {#if result.limit_only}
                  <span>
                    This market accepts limit orders only. The estimate assumes a limit price that
                    takes available liquidity.
                  </span>
                {/if}
                <span>
                  {result.product_id} · Order book
                  <time datetime={result.as_of}>{new Date(result.as_of).toLocaleTimeString()}</time>
                </span>
              {/if}
              <span>
                Assumes funds are already on Coinbase. Excludes deposits, withdrawals, network
                costs, and wrapping.
              </span>
            </InfoPopover>
          </header>
          <div aria-busy={loading}>
            {#if result}
              {@render amount(
                exactOut ? result.input_amount : result.output_amount,
                exactOut ? result.input_symbol : result.output_symbol,
                params,
                comparison?.differences.coinbase ?? ""
              )}
              {@render quoteRates(
                "Coinbase average trade price",
                result.input_amount,
                result.input_symbol,
                result.output_amount,
                result.output_symbol
              )}
            {/if}
          </div>
          <div class="coinbase-status" role="status" aria-label="Coinbase quote status">
            {#if loading}
              {result ? "Refreshing…" : error || "Loading order book…"}
            {:else if error}
              {result ? "Refresh failed" : error}
            {:else if coinbaseAged}
              {result?.limit_only ? "Older estimate · Limit only" : "Older estimate"}
            {:else if result?.limit_only}
              Limit only
            {/if}
          </div>
          {#if result}
            {@const market = result.product_id}
            <div class="coinbase-actions">
              <a
                class="trade-link"
                href={result.trade_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Coinbase Advanced ↗
              </a>
              <button
                class="coinbase-fee"
                type="button"
                aria-haspopup="dialog"
                title="Edit Coinbase taker fee"
                onclick={(event) => {
                  event.currentTarget.focus();
                  settingsStore.openSettings("coinbase-fee");
                }}
              >
                {result.fee_percent === null
                  ? "Before trading fees"
                  : `Assumed fee ${result.fee_percent}%`}
              </button>
              <button class="coinbase-copy-market" type="button" onclick={() => copyMarket(market)}>
                Copy {market}
              </button>
              <span class="coinbase-copy-status" role="status" aria-label="Market copy status">
                {copiedMarket?.id === market ? copiedMarket.message : "Paste in Advanced search."}
              </span>
            </div>
          {/if}
        </section>
      {/if}
    </div>
  {/if}
</div>
{#if dex}
  <section
    id="selected-dex-route"
    class="selected-dex-route"
    aria-label="Selected DEX route"
    tabindex="-1"
    bind:this={selectedRoute}
  >
    {@render dex(quoteForDexAge?.provider ?? null)}
  </section>
{/if}

<style>
  .venue-overview {
    display: flow-root;
  }
  .selected-dex-route {
    display: grid;
    gap: var(--section-gap);
    margin-top: var(--section-gap);
    scroll-margin-top: 1rem;
  }
  .venue-status {
    color: var(--text-muted);
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
  .coinbase-status {
    min-height: 1.5em;
    color: var(--text-muted);
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
  .dex-actions,
  .coinbase-actions {
    display: grid;
    align-items: center;
    gap: var(--section-gap);
  }
  .dex-actions:has(.trade-link) {
    grid-template-columns: max-content minmax(0, 1fr);
  }
  .dex-actions.gas-action {
    grid-template-columns: max-content minmax(0, 1fr);
    row-gap: 0;
  }
  .dex-actions.gas-action > :global(.quote-status) {
    grid-column: 1 / -1;
  }
  .coinbase-actions {
    grid-template-columns: minmax(0, 1fr) minmax(0, 7.5rem);
  }
  .coinbase-fee,
  .coinbase-copy-market {
    width: 100%;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font: 0.75rem/1.25 system-ui;
    text-transform: none;
    letter-spacing: normal;
    text-decoration: underline;
    text-align: end;
  }
  .coinbase-copy-market {
    text-align: start;
    overflow-wrap: anywhere;
  }
  .coinbase-copy-status {
    min-block-size: 3lh;
    font-size: 0.75rem;
    line-height: 1.25;
    color: var(--text-muted);
  }
  .coinbase-fee:hover,
  .coinbase-copy-market:hover {
    background: var(--bg-hover);
  }
  .venue-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--section-gap);
    align-items: start;
  }
  .venue-card {
    min-width: 0;
    border: var(--panel-border) solid var(--border-light);
    padding: var(--section-gap) var(--card-inset);
    background: var(--bg-muted);
    overflow-wrap: anywhere;
  }
  .venue-heading {
    position: relative;
    display: grid;
    grid-template:
      "title title  refresh info" 22px
      "age   winner refresh info" 22px / max-content minmax(0, 1fr) 44px 44px;
    align-items: center;
    min-height: 44px;
  }
  .dex-heading {
    grid-template:
      "title refresh info" minmax(22px, auto)
      "age   refresh info" 22px / minmax(0, 1fr) 44px 44px;
  }
  .dex-heading.has-slippage {
    grid-template:
      "title refresh info settings" minmax(22px, auto)
      "age   refresh info settings" 22px / minmax(0, 1fr) 44px 44px 44px;
  }
  .dex-heading .venue-title {
    display: flex;
    align-items: center;
    gap: var(--control-gap);
    overflow-wrap: anywhere;
  }
  /* Center the icons on the title line while keeping the full 44px hit areas. */
  .venue-heading > :global(button),
  .venue-heading :global(.info-trigger) {
    align-content: start;
    padding-block-start: 1px;
  }
  .venue-heading > :global(button) {
    padding-inline-start: var(--section-gap);
  }
  .venue-heading.has-slippage > :global(button) {
    padding-inline-start: 1rem;
  }
  .venue-heading:not(.has-slippage) > :global(.info-control) > :global(.info-trigger) {
    padding-inline-end: var(--section-gap);
  }
  .dex-heading.has-slippage > :global(.slippage-presets) :global(.info-trigger) {
    padding-inline-end: 1rem;
  }
  .dex-heading > :global(button),
  .dex-heading > :global(.info-control) {
    align-self: start;
  }
  .dex-heading > :global(.slippage-presets) {
    grid-area: settings;
    align-self: start;
  }
  .venue-heading > :global(.info-control) {
    grid-area: info;
  }
  .venue-title {
    grid-area: title;
    overflow-wrap: normal;
    line-height: 1.2;
  }
  .winner-slot {
    grid-area: winner;
    padding-inline-start: 0.25rem;
    font-size: 0.6875rem;
    line-height: 1;
  }
  h3 {
    font-size: 1.125rem;
    margin: 0;
  }
  .slippage-field,
  .quote-rates,
  .venue-row {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    align-items: baseline;
    gap: var(--section-gap);
    min-height: 1.375rem;
    font-size: 0.9375rem;
    line-height: 1.5;
  }
  .slippage-field {
    margin: 0;
  }
  .slippage-field dd {
    margin: 0;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  .venue-row {
    min-height: 44px;
    align-items: center;
    justify-items: end;
  }
  .venue-row button,
  .dex-actions > :global(button) {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    text-decoration: underline;
    font-size: inherit;
    text-transform: none;
    letter-spacing: normal;
  }
  .dex-actions.gas-action .trade-link,
  .dex-actions > :global(button) {
    font-size: 0.875rem;
    line-height: 1.25;
  }
  .dex-actions > :global(button) {
    text-align: end;
  }
  .dex-comparison {
    position: relative;
    display: flex;
    align-items: center;
    grid-column: 1 / -1;
    min-height: 1.375rem;
  }
  /* A Coinbase refresh can change the runner-up to a longer router name. */
  .dex-comparison.multiple {
    min-height: 2lh;
  }
  .dex-comparison > span {
    margin-inline-start: auto;
    text-wrap: balance;
  }
  .amounts {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px;
    align-items: center;
    font-size: 1rem;
    line-height: 1.25;
  }
  .amounts strong {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: end;
    column-gap: 0.25em;
    font-size: 1.125rem;
    text-align: right;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .amounts strong > span {
    min-width: 0;
  }
  .price-difference {
    grid-column: 1 / -1;
    text-align: end;
    font-size: 0.75rem;
    min-height: 1.5em;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .row-label {
    color: var(--text-muted);
  }
  .rate-values,
  .dex-comparison,
  .venue-row > span:last-child {
    text-align: right;
  }
  .quote-rates {
    row-gap: 0;
    margin-bottom: var(--control-gap);
    font-variant-numeric: tabular-nums;
  }
  .rate-values {
    display: grid;
  }
  .trade-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-size: 0.9375rem;
    color: var(--text);
  }
  @media (max-width: 375px) {
    h3 {
      font-size: 1rem;
    }
    .amounts strong {
      font-size: 1rem;
    }
    .slippage-field,
    .quote-rates,
    .venue-row {
      font-size: 0.875rem;
    }
  }
  @media (min-width: 600px) {
    .venue-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
