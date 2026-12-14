import type { components } from "../../generated/api-types.js";
import { canQuoteWallet, mergePreview } from "../quote-preview.js";
import { preferencesStore } from "./preferencesStore.svelte.js";
import { RATE_LIMIT_MESSAGE } from "../rate-limit.js";
import { apiClient } from "../api.js";

export type Quote = components["schemas"]["Quote"];
export type QuoteResponse = components["schemas"]["QuoteResponse"];
export interface CompareParams {
  chainId: number;
  from: string;
  to: string;
  amount: string;
  slippageBps: number;
  maxHops?: number;
  mode: "exactIn" | "exactOut";
  sender?: string;
  provider?: string;
  approvalSpender?: string;
}

export async function requestQuotes(
  params: CompareParams,
  signal?: AbortSignal
): Promise<QuoteResponse> {
  const { data, error, response } = await apiClient.GET("/quote", {
    params: { query: { ...params, ...preferencesStore.tokenSafetyQuery } },
    signal,
  });
  if (response?.status === 429) throw new Error(RATE_LIMIT_MESSAGE);
  if (error || !data) throw new Error(error?.error ?? "Quote request failed");
  return data;
}

class ComparisonStore {
  params = $state<CompareParams | null>(null);
  quotes = $state<Quote[]>([]);
  failures = $state<QuoteResponse["failures"]>([]);
  error = $state<string | null>(null);
  isLoading = $state(false);
  isStale = $state(false);
  gasPriceGwei = $state<string | null>(null);
  usdConversion = $state<QuoteResponse["usd_conversion"]>(null);
  recommendation = $state<string | null>(null);
  recommendationReason = $state<string | null>(null);
  recommendationBasis = $state<QuoteResponse["recommendation_basis"]>("none");
  gasAdjustedRate = $state<QuoteResponse["gas_adjusted_rate"]>();
  selectedProvider = $state<string | null>(null);
  workflowProvider = $state<string | null>(null);
  private approvalLock: { quote: Quote; spender: string } | null = null;
  routeChoiceRequired = $state(false);
  activeProvider = $derived(this.workflowProvider ?? this.selectedProvider ?? this.recommendation);
  activeQuote = $derived(
    this.routeChoiceRequired
      ? null
      : (this.quotes.find((quote) => quote.provider === this.activeProvider) ?? null)
  );
  mode = $state<"exactIn" | "exactOut">("exactIn");
  hasResults = $derived(
    this.quotes.length > 0 ||
      this.failures.length > 0 ||
      this.error !== null ||
      this.isLoading ||
      this.recommendationReason !== null
  );
  private providerExpiry = new WeakMap<Quote, number>();
  updatedAt = $state<number | null>(null);
  expiresAt = $derived(this.updatedAt === null ? 0 : this.updatedAt + 30_000);
  private abortController: AbortController | null = null;
  private sequence = 0;
  private refresh: { walletResult: Promise<void> | null; tokenSafetyFilter: boolean } | null = null;

  selectProvider(provider: string): void {
    this.releaseWorkflow();
    this.selectedProvider = provider;
  }

  releaseWorkflow(retainDisplay = false): void {
    this.selectedProvider = retainDisplay ? this.activeProvider : null;
    this.workflowProvider = null;
    this.approvalLock = null;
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
    if (retainResults) return;
    this.quotes = [];
    this.failures = [];
    this.error = null;
    this.gasPriceGwei = null;
    this.usdConversion = null;
    this.recommendation = null;
    this.recommendationReason = null;
    this.recommendationBasis = "none";
    this.gasAdjustedRate = undefined;
    this.selectedProvider = null;
    this.updatedAt = null;
  }

  isCurrent(quote: Quote): boolean {
    return !this.isStale && !this.isLoading && !this.error && this.quotes.includes(quote);
  }

  isFresh(quote: Quote): boolean {
    return this.isCurrent(quote) && Date.now() < (this.providerExpiry.get(quote) ?? this.expiresAt);
  }

  hasMatchingRefresh(quote: Quote): boolean {
    const params = this.params;
    if (!this.isLoading || !this.refresh || !params?.sender || !quote.sender) return false;
    return (
      params.sender.toLowerCase() === quote.sender.toLowerCase() &&
      params.chainId === quote.chainId &&
      params.from.toLowerCase() === quote.from.toLowerCase() &&
      params.to.toLowerCase() === quote.to.toLowerCase() &&
      params.amount === quote.amount &&
      params.slippageBps === quote.slippage_bps &&
      params.mode === quote.mode &&
      this.refresh.tokenSafetyFilter === preferencesStore.tokenSafetyFilter
    );
  }

  pendingWalletRefresh(quote: Quote): Promise<void> | null {
    return this.hasMatchingRefresh(quote) ? (this.refresh?.walletResult ?? null) : null;
  }

  lockApproval(quote: Quote, spender: string): void {
    this.approvalLock = { quote, spender: spender.toLowerCase() };
  }

  approvalSpender(params: CompareParams, provider: string | null): string | undefined {
    const lock = this.approvalLock;
    if (!lock) return undefined;
    const { quote, spender } = lock;
    return provider === quote.provider &&
      params.chainId === quote.chainId &&
      params.sender?.toLowerCase() === quote.sender?.toLowerCase() &&
      params.from.toLowerCase() === quote.from.toLowerCase() &&
      params.to.toLowerCase() === quote.to.toLowerCase() &&
      params.amount === quote.amount &&
      params.mode === quote.mode
      ? spender
      : undefined;
  }

  cancelProviderRefresh(): void {
    this.abortController?.abort();
  }

  async refreshProvider(quote: Quote): Promise<Quote> {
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
    try {
      const approvalSpender = this.approvalSpender(params, quote.provider);
      const data = await requestQuotes(
        { ...params, provider: quote.provider, approvalSpender },
        controller.signal
      );
      if (
        controller.signal.aborted ||
        this.params !== params ||
        tokenSafetyFilter !== preferencesStore.tokenSafetyFilter ||
        !this.isCurrent(quote)
      )
        throw new Error("Wallet or quote changed. Refresh quotes.");
      const fresh = data.quotes.find((candidate) => candidate.provider === quote.provider);
      if (
        !fresh ||
        (approvalSpender && fresh.execution?.approval?.spender.toLowerCase() !== approvalSpender)
      )
        throw new Error(
          `${quote.provider} is unavailable after refreshing. Select and review another route.`
        );
      const index = this.quotes.indexOf(quote);
      this.quotes[index] = fresh;
      const stored = this.quotes[index] ?? fresh;
      this.providerExpiry.set(stored, Date.now() + 30_000);
      return stored;
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  compare(
    params: CompareParams,
    balance?: { read: () => bigint | null; decimals: number }
  ): Promise<void> {
    const initial =
      balance && !canQuoteWallet(params, balance.read(), balance.decimals)
        ? { ...params, sender: undefined }
        : params;
    const tokenSafetyFilter = preferencesStore.tokenSafetyFilter;
    const result = this.loadQuotes(params, initial, balance);
    this.refresh = { walletResult: initial.sender ? result : null, tokenSafetyFilter };
    return result;
  }

  private async loadQuotes(
    params: CompareParams,
    initial: CompareParams,
    balance?: { read: () => bigint | null; decimals: number }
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
      const approvalSpender = this.approvalSpender(params, this.workflowProvider);
      const keepSpender = approvalSpender
        ? { approvalSpender, provider: this.workflowProvider ?? undefined }
        : {};
      let data = await requestQuotes({ ...initial, ...keepSpender }, controller.signal);
      if (sequence !== this.sequence || controller.signal.aborted) return;
      const raw = balance?.read() ?? null;
      if (
        balance &&
        !initial.sender &&
        params.sender &&
        raw !== null &&
        (params.mode === "exactIn"
          ? canQuoteWallet(params, raw, balance.decimals)
          : data.quotes.some((quote) => BigInt(quote.input_amount_raw) <= raw))
      ) {
        try {
          data = mergePreview(
            data,
            await requestQuotes({ ...params, ...keepSpender }, controller.signal)
          );
        } catch (error) {
          if (sequence !== this.sequence || controller.signal.aborted) return;
          this.error = `Wallet verification failed: ${error instanceof Error ? error.message : "Quote request failed"}`;
        }
      }
      if (sequence !== this.sequence || controller.signal.aborted) return;
      this.quotes = data.quotes;
      this.failures = data.failures;
      this.gasPriceGwei = data.gas_price_gwei;
      this.usdConversion = data.usd_conversion ?? null;
      this.recommendation = data.recommendation;
      this.recommendationReason = data.recommendation_reason;
      this.recommendationBasis = data.recommendation_basis;
      this.gasAdjustedRate = data.gas_adjusted_rate;
      this.mode = data.mode;
      this.selectedProvider = null;
      if (
        this.workflowProvider &&
        !data.quotes.some((quote) => quote.provider === this.workflowProvider)
      )
        this.routeChoiceRequired = true;
      this.updatedAt = data.quotes.length ? Date.now() : null;
      this.isStale = false;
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
