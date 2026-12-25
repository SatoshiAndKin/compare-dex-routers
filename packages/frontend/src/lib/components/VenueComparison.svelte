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
  import AmountCopy from "./AmountCopy.svelte";
  import TokenSymbol from "./TokenSymbol.svelte";
  import PositiveSlippageWarning from "./PositiveSlippageWarning.svelte";

  let {
    params,
    quotes,
    recommendation,
    selectedProvider,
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
    dexInfo,
    providers,
    onReviewDex,
  }: {
    params: CompareParams | null;
    quotes: Quote[];
    recommendation?: string | null;
    selectedProvider?: string | null;
    gasAdjustedRate?: QuoteResponse["gas_adjusted_rate"];
    nativePriceUsd?: string;
    dexRefreshDisabled?: boolean;
    stale: boolean;
    dexRefreshing?: boolean;
    watching?: boolean;
    quoteRequestedAt?: (quote: Quote) => number | null;
    dexRefresh?: Snippet<[number, number | null]>;
    dexStatus?: Snippet;
    dex?: Snippet<[string | null, Snippet]>;
    dexInfo?: Snippet<[() => void, string | null]>;
    providers?: Snippet<[string | null]>;
    onReviewDex?: (setupProvider: string) => boolean;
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
  let prices = $state<HTMLDivElement | null>(null);
  let priceHeight = $state(0);
  let dexPopover: InfoPopover;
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

  async function reviewDex(): Promise<void> {
    if (!displayedDex?.wallet_setup || !onReviewDex?.(displayedDex.provider)) {
      dexPopover.show();
      return;
    }
    await tick();
    const target = selectedRoute?.querySelector<HTMLElement>("#selected-dex-actions");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }

  // Save settled geometry. A refresh must not move the wallet controls below it.
  $effect(() => {
    if (!overviewPending && overview)
      untrack(() => {
        overviewHeight = overview?.getBoundingClientRect().height ?? 0;
        priceHeight = prices?.getBoundingClientRect().height ?? 0;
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
        quote.chainId === trade.chainId &&
        quote.from.toLowerCase() === trade.from.toLowerCase() &&
        quote.to.toLowerCase() === trade.to.toLowerCase() &&
        quote.mode === trade.mode &&
        quote.amount === trade.amount
    );
  });

  const pricedDex = $derived.by(() => {
    const nativePerToken = BigInt(gasAdjustedRate?.native_raw_per_token ?? "1");
    const tokenUnit = 10n ** BigInt(gasAdjustedRate?.token_decimals ?? 0);
    // Use the same unrounded integer scale as the API recommendation.
    return matchingDex.flatMap((quote) => {
      const rawAmount = BigInt(quote[amountField]);
      if (rawAmount <= 0n) return [];
      const value = rawAmount * nativePerToken;
      const gas =
        gasAdjustedRate && quote.simulation_status === "succeeded" && quote.gas_cost_native !== null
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
    });
  });

  const rankedDex = $derived.by(() => {
    const ranked = pricedDex
      .filter(({ quote }) => quote.simulation_status !== "failed")
      .sort((left, right) => {
        const order = comparePrices(left.amount, right.amount);
        if (order !== 0) return order;
        return Number(right.provider === recommendation) - Number(left.provider === recommendation);
      });
    // A watched account's after-gas comparison needs routes that simulated successfully.
    return watching && ranked.some((route) => route.gasKnown)
      ? ranked.filter((route) => route.gasKnown)
      : ranked;
  });
  const displayedRoute = $derived(
    selectedProvider ? pricedDex.find((route) => route.provider === selectedProvider) : rankedDex[0]
  );
  const displayedDex = $derived(displayedRoute?.quote ?? null);
  const betterUnverified = $derived(
    displayedDex &&
      displayedDex === rankedDex[0]?.quote &&
      displayedDex.simulation_status !== "succeeded" &&
      rankedDex.some(({ quote }) => quote.simulation_status === "succeeded")
  );
  const dexIncludesGas = $derived(rankedDex.some((route) => route.gasKnown));
  $effect(() => {
    if (displayedDex) lastDexQuote = displayedDex;
  });
  const quoteForDexAge = $derived(
    displayedDex ??
      (lastDexQuote &&
      quotes.includes(lastDexQuote) &&
      (!selectedProvider || lastDexQuote.provider === selectedProvider)
        ? lastDexQuote
        : null)
  );
  const dexBlock = $derived(quoteForDexAge?.quote_block);
  const dexRequestTime = $derived(
    quoteForDexAge ? (quoteRequestedAt?.(quoteForDexAge) ?? null) : null
  );
  const dexAgeTime = $derived(dexBlock ? dexBlock.timestamp * 1000 : dexRequestTime);
  const adjustedDexAmount = $derived(
    gasAdjustedRate && displayedRoute?.gasKnown
      ? formatUnits(
          displayedRoute.amount / BigInt(gasAdjustedRate.native_raw_per_token),
          gasAdjustedRate.token_decimals
        )
      : null
  );

  const needsGasEstimate = $derived(
    quoteForDexAge && adjustedDexAmount === null && !watching && !walletStore.isConnected
  );

  const comparison = $derived.by(() => {
    const [dex, nextDex] = stale ? [] : rankedDex;
    const shown = stale ? undefined : displayedRoute;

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
    const order = coinbase ? comparePrices(coinbase.amount, dex.amount) : 1;
    if (
      shown &&
      shown !== dex &&
      (shown.quote.simulation_status === "failed" || comparePrices(shown.amount, dex.amount) !== 0)
    ) {
      const reference = coinbase && order < 0 ? coinbase : dex;
      const difference = comparePrices(shown.amount, reference.amount);
      const label = difference > 0 ? shortfall : exactOut ? "lower cost" : "more value";
      const priceGap = gap(shown.amount, reference.amount, dex);
      return {
        winner: order <= 0 ? "coinbase" : null,
        provisional: order === 0 && !dex.gasKnown,
        label: order === 0 ? "Tied quoted price" : "Better quoted price",
        differences: {
          dex: difference === 0 ? "" : `${priceGap} ${label} vs ${reference.provider}`,
          coinbase:
            coinbase && order > 0 ? `${gap(coinbase.amount, dex.amount, dex)} ${shortfall}` : "",
        },
      };
    }
    if (coinbase) {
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

{#snippet venueTitle(venue: "dex" | "coinbase", name: string)}
  <h3 class="venue-title">
    {#if comparison?.winner === venue || comparison?.winner === "tie"}
      <span
        role="img"
        aria-label={comparison.provisional
          ? `Potential ${comparison.label.toLowerCase()}`
          : comparison.label}
      >
        ⭐
      </span>
    {/if}
    <span>{name}</span>
  </h3>
{/snippet}

{#snippet quoteRates(
  label: string,
  input: string,
  inputSymbol: string,
  output: string,
  outputSymbol: string
)}
  {@const rates = formatQuoteRates(input, inputSymbol, output, outputSymbol)}
  {#if rates}
    <div role="group" aria-label={label} class="quote-rates">
      {#each rates as rate}<span>{rate}</span>{/each}
    </div>
  {/if}
{/snippet}

{#snippet amount(
  value: string,
  symbol: string,
  pair: Pick<CompareParams, "chainId" | "from" | "to">,
  venue: "dex" | "coinbase"
)}
  {@const difference = comparison?.differences[venue]}
  <div class="amounts">
    {#if venue === "dex" && displayedDex}
      <PositiveSlippageWarning provider={displayedDex.provider} />
    {/if}
    <strong aria-label={exactOut ? "Sell amount" : "Buy amount"}>
      <span>{value}</span>
      <TokenSymbol chainId={pair.chainId} address={exactOut ? pair.from : pair.to} {symbol} />
    </strong>
    <AmountCopy {value} label={exactOut ? "Copy sell amount" : "Copy buy amount"} />
    <div
      class={["price-difference", venue === "dex" && result && rankedDex.length > 1 && "multiple"]}
    >
      {difference}
    </div>
  </div>
{/snippet}

<div
  class="venue-overview"
  bind:this={overview}
  style:min-height={overviewPending ? `${overviewHeight}px` : undefined}
>
  {#if params || dex || dexRefresh}
    <div class="venue-grid">
      <section aria-label="DEX router quotes" class="venue-card">
        <header class="venue-heading">
          {@render venueTitle("dex", quoteForDexAge?.provider ?? "Best quote")}
          {@render dexRefresh?.(now, dexAgeTime)}
          <InfoPopover label="About DEX prices and route details" bind:this={dexPopover}>
            {#snippet children(close)}
              {@render dexInfo?.(close, quoteForDexAge?.provider ?? null)}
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
                    ? "Comparable gas costs are unavailable."
                    : "Connect your wallet to get gas estimates when available."}
                </span>
              {/if}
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
            {/snippet}
          </InfoPopover>
        </header>
        <div bind:this={prices} style:min-height={overviewPending ? `${priceHeight}px` : undefined}>
          {#if displayedDex}
            {#if betterUnverified}
              <div class="unverified-price">Better quote · Unverified</div>
            {/if}
            {@render amount(
              exactOut ? displayedDex.input_amount : displayedDex.output_amount,
              exactOut ? displayedDex.from_symbol : displayedDex.to_symbol,
              displayedDex,
              "dex"
            )}
            {@render quoteRates(
              "DEX average trade price",
              displayedDex.input_amount,
              displayedDex.from_symbol,
              displayedDex.output_amount,
              displayedDex.to_symbol
            )}
            {#if !needsGasEstimate}
              <div class="venue-row">
                <span class="row-label">{exactOut ? "Cost with gas" : "Value after gas"}</span>
                {#if adjustedDexAmount !== null}
                  <span>
                    ≈ {adjustedDexAmount}
                    {exactOut ? displayedDex.from_symbol : displayedDex.to_symbol}
                  </span>
                {:else if watching}
                  <span class="venue-status">{dexRefreshing ? "Estimating…" : "Unavailable"}</span>
                {:else if walletStore.isConnected}
                  <button
                    class="trade-button"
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
        </div>
        {#snippet actions()}
          <div
            class={[
              "dex-actions",
              needsGasEstimate && "gas-action",
              !displayedDex && "pending-price",
            ]}
          >
            {#if quoteForDexAge && dex && (!walletStore.isConnected || quoteForDexAge.wallet_setup)}
              <button class="trade-button" type="button" onclick={reviewDex}>
                Review DEX route
              </button>
            {/if}
            {#if needsGasEstimate}
              <QuoteWalletButton
                label="Connect wallet for gas"
                ariaLabel="Connect wallet for gas estimates"
              />
            {/if}
            {@render dexStatus?.()}
          </div>
        {/snippet}
        {#if dex}
          <section
            id="selected-dex-route"
            class="selected-dex-route"
            aria-label="Selected DEX route"
            bind:this={selectedRoute}
          >
            {@render dex(quoteForDexAge?.provider ?? null, actions)}
          </section>
        {:else}
          {@render actions()}
        {/if}
      </section>
      {#if params}
        <section aria-label="Coinbase Advanced estimate" class="venue-card coinbase-estimate">
          <header class="venue-heading">
            {@render venueTitle("coinbase", "Coinbase Advanced")}
            <QuoteRefresh
              label="Refresh estimate"
              timerLabel="Coinbase estimate age"
              updatedAt={result ? Date.parse(result.as_of) : null}
              {now}
              {loading}
              onRefresh={() => revision++}
            />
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
                "coinbase"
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
                class="trade-button"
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
{@render providers?.(quoteForDexAge?.provider ?? null)}

<style>
  .venue-overview {
    display: flow-root;
  }
  .selected-dex-route {
    display: grid;
    min-width: 0;
    gap: var(--section-gap);
  }
  .unverified-price {
    color: var(--warning);
    font-size: 0.875rem;
    text-align: center;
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
  .dex-actions:not(:has(> button)) {
    min-height: 1.125rem;
  }
  .dex-actions:has(> button) {
    grid-template-columns: max-content minmax(0, 1fr);
    margin-block-start: var(--section-gap);
  }
  .dex-actions.gas-action {
    position: relative;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    row-gap: 0;
  }
  .dex-actions.gas-action > :global(.quote-status) {
    grid-column: 1 / -1;
  }
  .dex-actions.gas-action > :global(.quote-status:empty) {
    display: none;
  }
  .dex-actions.gas-action.pending-price > :global(.quote-status) {
    position: absolute;
    bottom: 100%;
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
    padding: var(--control-gap) var(--card-inset);
    background: var(--panel-bg);
    overflow-wrap: anywhere;
  }
  .venue-heading {
    margin-inline-end: calc(-1 * var(--card-inset));
    position: relative;
    display: grid;
    grid-template: "title refresh info" minmax(44px, auto) / minmax(0, 1fr) 44px 44px;
    align-items: center;
  }
  .venue-heading > :global(.info-control) {
    grid-area: info;
  }
  .venue-title {
    grid-area: title;
    display: flex;
    align-items: center;
    gap: var(--control-gap);
    overflow-wrap: anywhere;
    line-height: 1.2;
  }
  h3 {
    font-size: 1.125rem;
    margin: 0;
  }
  .venue-row {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    align-items: baseline;
    gap: var(--section-gap);
    min-height: 1.375rem;
    font-size: 0.9375rem;
    line-height: 1.5;
  }
  .venue-row {
    min-height: 44px;
    align-items: center;
    justify-items: end;
  }
  .amounts {
    position: relative;
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 44px;
    align-items: center;
    margin-inline: calc(-1 * var(--card-inset));
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .amounts > strong {
    grid-column: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: center;
    column-gap: 0.25em;
    font: 650 var(--amount-size)/1.2 system-ui;
    overflow-wrap: anywhere;
  }
  .amounts > strong > span {
    min-width: 0;
  }
  .price-difference {
    grid-column: 1 / -1;
    margin-inline: var(--card-inset);
    font-size: 0.8125rem;
    line-height: 1.4;
    min-height: 1lh;
    text-wrap: balance;
  }
  /* A Coinbase refresh can change the runner-up to a longer router name. */
  .price-difference.multiple {
    min-height: 2lh;
  }
  .row-label {
    color: var(--text-muted);
  }
  .venue-row > span:last-child {
    text-align: right;
  }
  .quote-rates {
    display: grid;
    margin-block-start: var(--control-gap);
    font-size: 0.9375rem;
    line-height: 1.5;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 375px) {
    h3 {
      font-size: 1rem;
    }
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
