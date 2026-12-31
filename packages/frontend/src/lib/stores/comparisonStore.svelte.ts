import { parseUnits } from "viem";
import type { components } from "../../generated/api-types.js";
import { canQuoteWallet } from "../quote-preview.js";
import { walletStore } from "./walletStore.svelte.js";
import { preferencesStore } from "./preferencesStore.svelte.js";
import { formStore } from "./formStore.svelte.js";
import { RATE_LIMIT_MESSAGE } from "../rate-limit.js";
import { apiClient } from "../api.js";
import { positiveSlippageLabel } from "../positive-slippage.js";

export type Quote = components["schemas"]["Quote"];
export type QuoteResponse = components["schemas"]["QuoteResponse"];
type ProviderFailure = QuoteResponse["failures"][number];
export interface CompareParams {
  chainId: number;
  from: string;
  to: string;
  amount: string;
  slippageBps: number;
  maxHops?: number;
  reserveAtoms?: boolean;
  mode: "exactIn" | "exactOut";
  sender?: string;
  provider?: string;
  approvalSpender?: string;
  approvalOnly?: boolean;
}

type PricedRoute = {
  quote: Quote;
  rate: QuoteResponse["gas_adjusted_rate"];
};

type RefreshedRoute = PricedRoute & {
  previous: Quote;
  requestedAt: number;
  approved: boolean;
};

type QuoteAllowance = "approved" | "approval" | "unavailable";
type ApprovalCheck = (quotes: Quote[]) => Promise<QuoteAllowance[]>;
type ApprovalWorkflow = { quote: Quote; check: ApprovalCheck };
type ApprovedComparison = {
  data: QuoteResponse;
  upgrade: Quote | null;
};

function bestRefreshedRoute<T extends PricedRoute>(routes: T[], exactOut: boolean): T | undefined {
  const rate = routes.every(({ quote, rate }) => rate && quote.gas_cost_native !== null)
    ? routes[0]?.rate
    : undefined;
  // A shared conversion rate makes estimates from separate provider requests comparable.
  const nativePerToken = BigInt(rate?.native_raw_per_token ?? "1");
  const tokenUnit = 10n ** BigInt(rate?.token_decimals ?? 0);
  const amount = (quote: Quote) => {
    const value =
      BigInt(exactOut ? quote.input_amount_raw : quote.output_amount_raw) * nativePerToken;
    const gas =
      rate && quote.gas_cost_native !== null
        ? parseUnits(quote.gas_cost_native, rate.native_decimals) * tokenUnit
        : 0n;
    return exactOut ? value + gas : value - gas;
  };
  return routes.reduce<{ route: T; amount: bigint } | undefined>((best, route) => {
    const value = amount(route.quote);
    return !best || (exactOut ? value < best.amount : value > best.amount)
      ? { route, amount: value }
      : best;
  }, undefined)?.route;
}

function providerAllowed(provider: string): boolean {
  return !preferencesStore.skipPositiveSlippage || !positiveSlippageLabel(provider);
}

// Older API instances can still return a failed simulation as a priced quote.
function separateFailedSimulations(data: QuoteResponse): QuoteResponse {
  const failed = data.quotes.filter((quote) => quote.simulation_status === "failed");
  if (!failed.length) return data;
  const quotes = data.quotes.filter((quote) => quote.simulation_status !== "failed");
  const failures = [...data.failures];
  for (const quote of failed) {
    if (quotes.some((other) => other.provider === quote.provider)) continue;
    if (failures.some((failure) => failure.provider === quote.provider)) continue;
    failures.push({
      provider: quote.provider,
      stage: "simulation",
      error: {
        name: "SimulationError",
        message: quote.simulation_reason ?? "Refresh to retry simulation.",
        code: null,
        details: null,
        cause: null,
      },
    });
  }
  return { ...data, quotes, failures };
}

function filterPositiveSlippage(data: QuoteResponse, walletQuote: boolean): QuoteResponse {
  const quotes = data.quotes.filter((quote) => !positiveSlippageLabel(quote.provider));
  const failures = data.failures.filter((failure) => !positiveSlippageLabel(failure.provider));
  if (quotes.length === data.quotes.length && failures.length === data.failures.length) return data;

  const recommendation =
    data.recommendation && positiveSlippageLabel(data.recommendation)
      ? (quotes.find((quote) => !walletQuote || quote.simulation_status === "succeeded")
          ?.provider ?? null)
      : data.recommendation;
  let reason = data.recommendation_reason;
  if (quotes.length === 0) reason = "No quotes remain with the positive-slippage filter on.";
  else if (data.recommendation && !recommendation)
    reason = "No verified route remains with the positive-slippage filter on.";
  return {
    ...data,
    quotes,
    failures,
    recommendation,
    recommendation_basis: recommendation ? data.recommendation_basis : "none",
    recommendation_reason: reason,
  };
}

export async function requestQuotes(
  params: CompareParams,
  signal?: AbortSignal
): Promise<QuoteResponse> {
  const skipPositiveSlippage = preferencesStore.skipPositiveSlippage;
  const { data, error, response } = await apiClient.GET("/quote", {
    params: { query: { ...params, ...preferencesStore.tokenSafetyQuery } },
    signal,
  });
  if (response?.status === 429) throw new Error(RATE_LIMIT_MESSAGE);
  if (error || !data) throw new Error(error?.error ?? "Quote request failed");
  const result = separateFailedSimulations(data);
  return skipPositiveSlippage ? filterPositiveSlippage(result, Boolean(params.sender)) : result;
}

class ComparisonStore {
  params = $state<CompareParams | null>(null);
  quotes = $state<Quote[]>([]);
  failures = $state<QuoteResponse["failures"]>([]);
  error = $state<string | null>(null);
  isLoading = $state(false);
  isStale = $state(false);
  private pricesInvalidated = $state(false);
  venuePricesStale = $derived(this.pricesInvalidated || Boolean(this.error));
  gasPriceGwei = $state<string | null>(null);
  usdConversion = $state<QuoteResponse["usd_conversion"]>(null);
  recommendation = $state<string | null>(null);
  recommendationReason = $state<string | null>(null);
  recommendationBasis = $state<QuoteResponse["recommendation_basis"]>("none");
  gasAdjustedRate = $state<QuoteResponse["gas_adjusted_rate"]>();
  selectedProvider = $state<string | null>(null);
  workflowProvider = $state<string | null>(null);
  private approvalWorkflow = $state.raw<ApprovalWorkflow | null>(null);
  approvalUpgrade = $state<{ quote: Quote; requestedAt: number } | null>(null);
  routeChoiceRequired = $state(false);
  activeProvider = $derived(this.workflowProvider ?? this.selectedProvider ?? this.recommendation);
  // A wallet can connect before the new request starts. Never publish a retained
  // preview or another account's simulation in that interval.
  // Only an approval-only response that cannot proceed to simulation may display a wallet preview.
  private balanceOnly = $state(false);
  walletRoutes = $derived(
    walletStore.isConnected
      ? this.quotes.filter(
          (quote) =>
            quote.sender?.toLowerCase() === walletStore.address?.toLowerCase() &&
            quote.chainId === walletStore.chainId
        )
      : []
  );
  pricedQuotes = $derived(
    walletStore.isConnected
      ? this.walletRoutes.filter(
          (quote) =>
            quote.simulation_status === "succeeded" ||
            (this.balanceOnly && quote.simulation_status === "not_run")
        )
      : this.quotes
  );
  activeQuote = $derived(
    this.routeChoiceRequired
      ? null
      : (this.pricedQuotes.find((quote) => quote.provider === this.activeProvider) ?? null)
  );
  activeSetup = $derived(
    !walletStore.isConnected || this.routeChoiceRequired
      ? null
      : (this.walletRoutes.find(
          (quote) => quote.provider === this.activeProvider && quote.wallet_setup
        ) ?? null)
  );
  mode = $state<"exactIn" | "exactOut">("exactIn");
  hasResults = $derived(
    this.quotes.length > 0 ||
      this.failures.length > 0 ||
      this.error !== null ||
      this.isLoading ||
      this.recommendationReason !== null
  );
  private quoteRequestTimes = new WeakMap<Quote, number>();
  private abortController: AbortController | null = null;
  private sequence = 0;
  private refresh: { walletResult: Promise<void> | null; tokenSafetyFilter: boolean } | null = null;

  selectProvider(provider: string): void {
    if (!providerAllowed(provider)) return;
    this.releaseWorkflow();
    this.selectedProvider = provider;
  }

  get comparingApprovedTrades(): boolean {
    return this.approvalWorkflow !== null;
  }

  releaseWorkflow(retainDisplay = false): void {
    this.selectedProvider = retainDisplay ? this.activeProvider : null;
    this.workflowProvider = null;
    this.approvalWorkflow = null;
    this.approvalUpgrade = null;
    this.routeChoiceRequired = false;
  }

  cancel(): void {
    this.params = null;
    this.refresh = null;
    this.sequence++;
    this.abortController?.abort();
    this.abortController = null;
    this.isLoading = false;
  }

  invalidate(retainResults = false): void {
    this.cancel();
    this.releaseWorkflow(retainResults);
    // Retained results are display-only until a replacement request succeeds.
    this.isStale = retainResults;
    this.pricesInvalidated = true;
    if (retainResults) {
      if (preferencesStore.skipPositiveSlippage) {
        this.quotes = this.quotes.filter((quote) => !positiveSlippageLabel(quote.provider));
        this.failures = this.failures.filter((failure) => !positiveSlippageLabel(failure.provider));
        if (this.selectedProvider && positiveSlippageLabel(this.selectedProvider))
          this.selectedProvider = null;
        if (this.recommendation && positiveSlippageLabel(this.recommendation)) {
          this.recommendation = null;
          this.recommendationBasis = "none";
          this.recommendationReason = null;
        }
      }
      return;
    }
    this.quotes = [];
    this.balanceOnly = false;
    this.failures = [];
    this.error = null;
    this.gasPriceGwei = null;
    this.usdConversion = null;
    this.recommendation = null;
    this.recommendationReason = null;
    this.recommendationBasis = "none";
    this.gasAdjustedRate = undefined;
    this.selectedProvider = null;
  }

  isCurrent(quote: Quote): boolean {
    return (
      !this.isStale &&
      !this.isLoading &&
      !this.error &&
      providerAllowed(quote.provider) &&
      this.quotes.includes(quote)
    );
  }

  quoteRequestedAt(quote: Quote): number | null {
    return this.quoteRequestTimes.get(quote) ?? null;
  }

  hasMatchingRefresh(quote: Quote): boolean {
    const params = this.params;
    if (!this.isLoading || !this.refresh || !params?.sender || !quote.sender) return false;
    return (
      providerAllowed(quote.provider) &&
      params.sender.toLowerCase() === quote.sender.toLowerCase() &&
      params.chainId === quote.chainId &&
      params.from.toLowerCase() === quote.from.toLowerCase() &&
      params.to.toLowerCase() === quote.to.toLowerCase() &&
      params.amount === quote.amount &&
      params.slippageBps === quote.slippage_bps &&
      (params.reserveAtoms ?? false) === (params.chainId === 1 && formStore.reserveAtoms) &&
      params.mode === quote.mode &&
      this.refresh.tokenSafetyFilter === preferencesStore.tokenSafetyFilter
    );
  }

  pendingWalletRefresh(quote: Quote): Promise<void> | null {
    return this.hasMatchingRefresh(quote) ? (this.refresh?.walletResult ?? null) : null;
  }

  async compareAfterApproval(quote: Quote, check: ApprovalCheck): Promise<void> {
    const params = this.params;
    const approval = quote.execution?.approval;
    if (!params || !approval || !this.isCurrent(quote))
      throw new Error("Wallet or quote changed. Refresh quotes.");
    this.approvalWorkflow = { quote, check };
    await this.compare(params);
  }

  selectApprovalUpgrade(): void {
    const upgrade = this.approvalUpgrade;
    if (!upgrade || this.isLoading || this.isStale || this.error) return;
    const previous = this.quotes.find(({ provider }) => provider === upgrade.quote.provider);
    if (!previous) return;
    this.replaceQuote(previous, upgrade.quote, upgrade.requestedAt);
    this.selectProvider(upgrade.quote.provider);
  }

  private approvalFor(params: CompareParams): ApprovalWorkflow | null {
    const workflow = this.approvalWorkflow;
    if (!workflow) return null;
    const { quote } = workflow;
    return params.chainId === quote.chainId &&
      params.sender?.toLowerCase() === quote.sender?.toLowerCase() &&
      params.from.toLowerCase() === quote.from.toLowerCase() &&
      params.to.toLowerCase() === quote.to.toLowerCase() &&
      params.amount === quote.amount &&
      params.mode === quote.mode
      ? workflow
      : null;
  }

  private async compareExistingAllowances(
    data: QuoteResponse,
    previous: Quote[],
    workflow: ApprovalWorkflow,
    params: CompareParams,
    signal: AbortSignal
  ): Promise<ApprovedComparison> {
    const rate = data.recommendation_basis === "gas_adjusted" ? data.gas_adjusted_rate : undefined;
    const exactOut = params.mode === "exactOut";
    const seen = new Set<string>();
    const earlier = [workflow.quote, ...previous].filter((quote) => {
      const spender = quote.execution?.approval?.spender.toLowerCase();
      if (!spender || !quote.execution?.wallet_simulation) return false;
      const key = JSON.stringify([quote.provider, spender]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const states = await workflow.check(data.quotes);
    const ready = new Map<string, PricedRoute>();
    const needsApproval: PricedRoute[] = [];
    data.quotes.forEach((quote, i) => {
      if (states[i] === "approved") ready.set(quote.provider, { quote, rate });
      if (states[i] === "approval") needsApproval.push({ quote, rate });
    });

    // The all-provider response publishes one route per provider. When it
    // changes spender, ask the provider for a fresh route under the old allowance.
    const fallbacks = await Promise.all(
      earlier.map(async (quote) => {
        const approvalSpender = quote.execution?.approval?.spender.toLowerCase();
        if (!approvalSpender || ready.has(quote.provider)) return null;
        const current = data.quotes.find((candidate) => candidate.provider === quote.provider);
        if (current?.execution?.approval?.spender.toLowerCase() === approvalSpender) return null;
        const response = await requestQuotes(
          { ...params, provider: quote.provider, approvalSpender },
          signal
        ).catch(() => null);
        return (
          response?.quotes.find(
            (candidate) =>
              candidate.provider === quote.provider &&
              candidate.execution?.approval?.spender.toLowerCase() === approvalSpender
          ) ?? null
        );
      })
    );
    const alternatives = fallbacks.filter((quote) => quote !== null);
    const alternativeStates = await workflow.check(alternatives);
    alternatives.forEach((quote, i) => {
      if (alternativeStates[i] !== "approved") return;
      const previous = ready.get(quote.provider);
      const route = { quote, rate };
      ready.set(
        quote.provider,
        bestRefreshedRoute(previous ? [previous, route] : [route], exactOut) ?? route
      );
    });

    const approved = [...ready.values()];
    const winner = bestRefreshedRoute(approved, exactOut);
    const best = bestRefreshedRoute([...approved, ...needsApproval], exactOut);
    const quotes = new Map(data.quotes.map((quote) => [quote.provider, quote]));
    for (const { quote } of approved) quotes.set(quote.provider, quote);
    return {
      data: {
        ...data,
        quotes: [...quotes.values()],
        recommendation: winner?.quote.provider ?? null,
        recommendation_reason: winner
          ? "Best fresh trade with your existing allowances."
          : "No fresh route can swap with your existing allowances.",
      },
      upgrade: best && needsApproval.includes(best) ? best.quote : null,
    };
  }

  private applyApprovedComparison(result: ApprovedComparison, requestedAt: number): void {
    this.workflowProvider = result.data.recommendation;
    this.routeChoiceRequired = !this.workflowProvider;
    this.approvalUpgrade = result.upgrade ? { quote: result.upgrade, requestedAt } : null;
  }

  cancelProviderRefresh(): void {
    this.abortController?.abort();
  }

  private async withProviderRefresh<T>(
    quote: Quote,
    refresh: (params: CompareParams, signal: AbortSignal, assertCurrent: () => void) => Promise<T>
  ): Promise<T> {
    const params = this.params;
    if (!params?.sender || !(this.isCurrent(quote) || this.hasMatchingRefresh(quote)))
      throw new Error("Wallet or quote changed. Refresh quotes.");
    if (this.isLoading) {
      this.cancel();
      this.params = params;
      this.isStale = false;
    }
    const controller = new AbortController();
    this.abortController = controller;
    const tokenSafetyFilter = preferencesStore.tokenSafetyFilter;
    const assertCurrent = () => {
      if (
        controller.signal.aborted ||
        this.params !== params ||
        tokenSafetyFilter !== preferencesStore.tokenSafetyFilter ||
        !this.isCurrent(quote)
      )
        throw new Error("Wallet or quote changed. Refresh quotes.");
    };
    try {
      return await refresh(params, controller.signal, assertCurrent);
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  private replaceQuote(previous: Quote, fresh: Quote, requestedAt: number): Quote {
    const index = this.quotes.indexOf(previous);
    this.quotes[index] = fresh;
    const stored = this.quotes[index] ?? fresh;
    this.quoteRequestTimes.set(stored, requestedAt);
    return stored;
  }

  private removeFailedQuote(failure: ProviderFailure): void {
    this.quotes = this.quotes.filter((quote) => quote.provider !== failure.provider);
    this.failures = [
      ...this.failures.filter((item) => item.provider !== failure.provider),
      failure,
    ];
    if (this.recommendation === failure.provider) {
      this.recommendation = null;
      this.recommendationBasis = "none";
      this.recommendationReason = "Refresh quotes to compare the remaining routes.";
    }
  }

  refreshProvider(quote: Quote): Promise<Quote> {
    return this.withProviderRefresh(quote, async (params, signal, assertCurrent) => {
      const requestedAt = Date.now();
      const data = await requestQuotes({ ...params, provider: quote.provider }, signal);
      assertCurrent();
      const fresh = data.quotes.find((candidate) => candidate.provider === quote.provider);
      const failure = data.failures.find(
        (item) => item.provider === quote.provider && item.stage === "simulation"
      );
      if (!fresh && failure) this.removeFailedQuote(failure);
      if (!fresh)
        throw new Error(
          `${quote.provider} is unavailable after refreshing. Select and review another route.`
        );
      return this.replaceQuote(quote, fresh, requestedAt);
    });
  }

  refreshApprovedRoutes(
    anchor: Quote,
    hasApproval: (quote: Quote, refreshed: boolean) => Promise<boolean>
  ): Promise<Quote> {
    return this.withProviderRefresh(anchor, async (params, signal, assertCurrent) => {
      const workflow = this.approvalFor(params);
      if (workflow) {
        const requestedAt = Date.now();
        const data = await requestQuotes(params, signal);
        const result = await this.compareExistingAllowances(
          data,
          this.quotes,
          workflow,
          params,
          signal
        );
        assertCurrent();
        this.applyApprovedComparison(result, requestedAt);
        this.publishQuotes(result.data, requestedAt, false, false);
        if (!this.activeQuote)
          throw new Error("No refreshed route can swap with your existing approvals.");
        return this.activeQuote;
      }
      const attempts = await Promise.allSettled(
        this.quotes
          .filter((quote) => this.isCurrent(quote))
          .map(async (previous): Promise<RefreshedRoute | ProviderFailure | null> => {
            if (!(await hasApproval(previous, false))) return null;
            assertCurrent();
            const approvalSpender = previous.execution?.wallet_simulation
              ? previous.execution.approval?.spender
              : undefined;
            const requestedAt = Date.now();
            const data = await requestQuotes(
              { ...params, provider: previous.provider, approvalSpender },
              signal
            );
            const quote = data.quotes.find((candidate) => candidate.provider === previous.provider);
            if (!quote)
              return (
                data.failures.find(
                  (item) => item.provider === previous.provider && item.stage === "simulation"
                ) ?? null
              );
            if (
              approvalSpender &&
              quote.execution?.approval?.spender.toLowerCase() !== approvalSpender.toLowerCase()
            )
              return null;
            assertCurrent();
            return {
              previous,
              quote,
              requestedAt,
              rate:
                data.recommendation_basis === "gas_adjusted" ? data.gas_adjusted_rate : undefined,
              approved: await hasApproval(quote, true),
            };
          })
      );
      assertCurrent();
      const refreshed: RefreshedRoute[] = [];
      for (const attempt of attempts) {
        if (attempt.status !== "fulfilled" || !attempt.value) continue;
        if ("stage" in attempt.value) this.removeFailedQuote(attempt.value);
        else refreshed.push(attempt.value);
      }
      const winner = bestRefreshedRoute(
        refreshed.filter(({ approved }) => approved),
        anchor.mode === "exactOut"
      );
      let selected: Quote | undefined;
      for (const route of refreshed) {
        if (route.approved || route.quote.simulation_status !== "succeeded") {
          const stored = this.replaceQuote(route.previous, route.quote, route.requestedAt);
          if (route === winner) selected = stored;
        }
      }
      if (!selected) {
        if (
          attempts.some(
            (attempt) =>
              attempt.status === "rejected" &&
              attempt.reason instanceof Error &&
              attempt.reason.message === RATE_LIMIT_MESSAGE
          )
        )
          throw new Error(RATE_LIMIT_MESSAGE);
        throw new Error("No refreshed route can swap with your existing approvals.");
      }
      this.workflowProvider = selected.provider;
      return selected;
    });
  }

  compare(
    params: CompareParams,
    balance?: { read: () => bigint | null; decimals: number }
  ): Promise<void> {
    const initial =
      params.sender && balance && !canQuoteWallet(params, balance.read(), balance.decimals)
        ? { ...params, approvalOnly: true }
        : params;
    const tokenSafetyFilter = preferencesStore.tokenSafetyFilter;
    const result = this.loadQuotes(params, initial, balance);
    this.refresh = {
      walletResult: initial.sender && !initial.approvalOnly ? result : null,
      tokenSafetyFilter,
    };
    return result;
  }

  compareWatched(params: CompareParams, address: string): Promise<void> {
    return this.loadQuotes(params, { ...params, sender: address }, undefined, true);
  }

  private publishQuotes(
    data: QuoteResponse,
    requestedAt: number,
    watching: boolean,
    balanceOnly: boolean
  ): void {
    this.balanceOnly = balanceOnly;
    // A watched account's simulation provides prices and costs only.
    this.quotes = watching
      ? data.quotes.map((quote) => ({
          ...quote,
          sender: null,
          execution: null,
          wallet_setup: undefined,
        }))
      : data.quotes;
    for (const quote of this.quotes) this.quoteRequestTimes.set(quote, requestedAt);
    this.failures = data.failures;
    this.gasPriceGwei = data.gas_price_gwei;
    this.usdConversion = data.usd_conversion ?? null;
    this.recommendation = data.recommendation;
    this.recommendationReason = data.recommendation_reason;
    this.recommendationBasis = data.recommendation_basis;
    this.gasAdjustedRate = data.gas_adjusted_rate;
    this.mode = data.mode;
    this.selectedProvider =
      balanceOnly && !data.recommendation ? (data.quotes[0]?.provider ?? null) : null;
  }

  private async loadQuotes(
    params: CompareParams,
    initial: CompareParams,
    balance?: { read: () => bigint | null; decimals: number },
    watching = false
  ): Promise<void> {
    this.cancel();
    this.error = null;
    this.params = { ...params };
    this.isLoading = true;
    this.isStale = true;
    const sequence = this.sequence;
    const controller = new AbortController();
    this.abortController = controller;
    try {
      const workflow = watching ? null : this.approvalFor(params);
      let requestedAt = Date.now();
      let data = await requestQuotes(initial, controller.signal);
      if (sequence !== this.sequence || controller.signal.aborted) return;
      if (
        watching &&
        !data.recommendation &&
        !data.failures.some((item) => item.stage === "simulation")
      ) {
        requestedAt = Date.now();
        data = await requestQuotes(params, controller.signal);
        if (sequence !== this.sequence || controller.signal.aborted) return;
      }
      const raw = balance?.read() ?? null;
      let balanceOnly = Boolean(initial.approvalOnly);
      if (
        balance &&
        initial.approvalOnly &&
        raw !== null &&
        (params.mode === "exactIn"
          ? canQuoteWallet(params, raw, balance.decimals)
          : data.quotes.some(
              (quote) => BigInt(quote.max_input_amount_raw ?? quote.input_amount_raw) <= raw
            ))
      ) {
        balanceOnly = false;
        try {
          requestedAt = Date.now();
          data = await requestQuotes(params, controller.signal);
        } catch (error) {
          if (sequence !== this.sequence || controller.signal.aborted) return;
          this.error = `Wallet verification failed: ${error instanceof Error ? error.message : "Quote request failed"}`;
          data = { ...data, quotes: [], recommendation: null, recommendation_basis: "none" };
        }
      }
      if (sequence !== this.sequence || controller.signal.aborted) return;
      if (workflow && !balanceOnly) {
        const result = await this.compareExistingAllowances(
          data,
          this.quotes,
          workflow,
          params,
          controller.signal
        );
        if (sequence !== this.sequence || controller.signal.aborted) return;
        if (this.approvalWorkflow === workflow) {
          this.applyApprovedComparison(result, requestedAt);
          data = result.data;
        }
      }
      this.publishQuotes(data, requestedAt, watching, balanceOnly);
      if (
        this.workflowProvider &&
        !data.quotes.some((quote) => quote.provider === this.workflowProvider)
      )
        this.routeChoiceRequired = true;
      this.isStale = false;
      this.pricesInvalidated = false;
    } catch (error) {
      if (sequence !== this.sequence || controller.signal.aborted) return;
      this.error = error instanceof Error ? error.message : "Quote request failed";
    } finally {
      if (sequence === this.sequence) {
        this.isLoading = false;
        this.refresh = null;
        this.abortController = null;
      }
    }
  }
}
export const comparisonStore = new ComparisonStore();
