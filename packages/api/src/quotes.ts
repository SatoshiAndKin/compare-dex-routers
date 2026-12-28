import {
  prepareQuotes,
  simulateQuote,
  isNativeToken,
  type Quote,
  type SimulationResult,
  type SuccessfulQuote,
  type SwapParams,
} from "@spandex/core";
import { formatUnits, parseUnits, type Address } from "viem";
import {
  getClient,
  getRpcUrl,
  getSpandexConfig,
  getTokenDecimals,
  getTokenSymbol,
  getNativeAsset,
} from "./config.js";
import { getGasPriceWithCache } from "./gas-price.js";
import { lookupQuoteBlocks } from "./quote-block.js";
import { logger } from "./logger.js";
import { InvalidQuoteAmount, type QuoteParams } from "./quote.js";
import type { QuoteResponse, QuoteResult, ProviderFailure } from "./quote-response.js";
import { redact, redactText } from "./redaction.js";
import { captureSwapSimulation, type AccessListResult } from "./access-list-comparison.js";
import { priceVeloraBuy } from "./velora-buy.js";
import { createApprovalGasEstimator } from "./approval-gas.js";
import type { BlockedTokenlistSnapshot, BlockDetails } from "./blocked-tokenlist.js";
import { fetchZeroXPrice, logZeroXFailure, type ZeroXPrice } from "./zero-x-price.js";
import { fetchFlashprofitsPrices, type FlashprofitsPrice } from "./flashprofits.js";
import {
  compareDefiLlamaPrice,
  getQuoteUsdPrices,
  nativeToUsd,
  nativeUsdConversion,
} from "./usd-price.js";

// Used only for previews and exchange-rate estimates. Its calldata never leaves the API.
const PREVIEW_ACCOUNT: Address = "0xEe7aE85f2Fe2239E27D9c1E23fFFe168D63b4055";
const config = getSpandexConfig();
const zeroXApiKey = process.env.ZEROX_API_KEY?.trim();
const previewConfig = zeroXApiKey
  ? { ...config, aggregators: config.aggregators.filter((provider) => provider.name() !== "0x") }
  : config;
const rates = new Map<string, { nativeRaw: bigint; tokenRaw: bigint; timestamp: number }>();
const RATE_TTL_MS = 60_000;

type IndicativePrice = Awaited<ReturnType<typeof fetchZeroXPrice>>;
type ProviderQuote =
  Quote | IndicativePrice | Awaited<ReturnType<typeof fetchFlashprofitsPrices>>[number];
type QuoteSimulation =
  | Pick<
      Extract<SimulationResult, { success: true }>,
      "success" | "outputAmount" | "gasUsed" | "approvalGasUsed"
    >
  | Extract<SimulationResult, { success: false }>;
export type PricedQuote = ProviderQuote & {
  maxInputAmount?: bigint;
  walletExecution?: QuoteResult["execution"];
  simulation: QuoteSimulation | null;
  simulationReason: string | null;
  preview: boolean;
  compareAccessList?: () => Promise<AccessListResult | null>;
};

function logProviderFailure(quote: Quote) {
  if (!quote.success && quote.provider === "0x" && quote.error?.details) {
    const details = quote.error.details as {
      status?: unknown;
      upstreamRequestId?: unknown;
    };
    if (typeof details.status === "number") {
      logZeroXFailure(details.status, details.upstreamRequestId);
    }
  }
}

function usable(quote: ProviderQuote, minimumOutput: bigint): boolean {
  return quote.success && quote.inputAmount > 0n && quote.outputAmount >= minimumOutput;
}

function pricingBlockNumber(quote: SuccessfulQuote | ZeroXPrice | FlashprofitsPrice) {
  if ("pricingBlockNumber" in quote) return quote.pricingBlockNumber;
  if (!("details" in quote)) return undefined;
  if (quote.provider === "0x") {
    const number = quote.details?.blockNumber;
    return typeof number === "string" && /^\d+$/.test(number) ? BigInt(number) : undefined;
  }
  if (quote.provider === "velora") {
    const number = quote.details?.priceRoute?.blockNumber;
    return typeof number === "number" && Number.isSafeInteger(number) && number >= 0
      ? BigInt(number)
      : undefined;
  }
}

type TokenMetadata = {
  inputDecimals: number;
  outputDecimals: number;
  fromSymbol: string;
  toSymbol: string;
};

async function requestQuotes(
  params: QuoteParams,
  metadata: TokenMetadata & ReturnType<typeof lookupQuoteBlocks>,
  blocklist: BlockedTokenlistSnapshot | undefined,
  tokenSafetyFilter: boolean,
  signal?: AbortSignal
) {
  const { inputDecimals, outputDecimals, fromSymbol, toSymbol } = metadata;
  const common = {
    chainId: params.chainId,
    inputToken: params.from as Address,
    outputToken: params.to as Address,
    slippageBps: params.slippageBps,
    swapperAccount: (params.sender as Address | undefined) ?? PREVIEW_ACCOUNT,
  };
  const swap: SwapParams =
    params.mode === "exactOut"
      ? { ...common, mode: "targetOut", outputAmount: parseUnits(params.amount, outputDecimals) }
      : { ...common, mode: "exactIn", inputAmount: parseUnits(params.amount, inputDecimals) };
  const client = getClient(params.chainId);
  const exactOutput = swap.mode === "targetOut" ? swap.outputAmount : null;
  const minimumOutput = exactOutput ?? 1n;
  const preview = !params.sender;
  const simulationReason = preview
    ? "Preview quote; wallet simulation not run."
    : params.approvalOnly
      ? "Approval check only. Refresh with enough sell tokens to simulate the swap."
      : null;
  const compareWalletGas = params.chainId === 1 && !simulationReason;
  const comparison = compareWalletGas
    ? { rpcUrl: getRpcUrl(params.chainId), signal, reference: metadata.reference }
    : undefined;
  const deadline = config.options.deadlineMs ?? 10_000;
  const flashprofitsUrl = swap.chainId === 1 ? process.env.FLASHPROFITS_BASE_URL : undefined;
  const requestedProvider = params.provider;
  const baseConfig = preview ? previewConfig : config;
  const externalProvider =
    requestedProvider === "0x" ||
    baseConfig.aggregators.some((provider) => provider.name() === requestedProvider);
  const wants = (provider: string) => !requestedProvider || requestedProvider === provider;
  const flashprofits =
    flashprofitsUrl && !externalProvider
      ? fetchFlashprofitsPrices(
          flashprofitsUrl,
          swap,
          signal,
          preview ? undefined : client,
          params.maxHops,
          requestedProvider,
          params.approvalSpender,
          comparison,
          params.reserveAtoms,
          params.approvalOnly
        )
      : null;
  const indicativePrice =
    preview && zeroXApiKey && swap.mode === "exactIn" && wants("0x")
      ? fetchZeroXPrice(zeroXApiKey, swap, deadline)
      : null;
  const requested = baseConfig.aggregators.filter((provider) => wants(provider.name()));
  const tradeConfig = {
    ...baseConfig,
    aggregators: requested.filter(
      (provider) => exactOutput === null || (swap.chainId === 1 && provider.name() === "velora")
    ),
  };
  const quotes = tradeConfig.aggregators.length
    ? await Promise.all(
        await prepareQuotes({
          config: tradeConfig,
          swap,
          signal,
          mapFn: async (quote): Promise<PricedQuote> => {
            logProviderFailure(quote);
            if (swap.mode === "targetOut" && quote.success) {
              if (quote.provider !== "velora")
                return {
                  success: false,
                  provider: quote.provider,
                  error: new Error("Unsupported Exact Output provider"),
                  simulation: null,
                  simulationReason,
                  preview,
                };
              return priceVeloraBuy(quote, swap, {
                config: tradeConfig,
                client: preview ? undefined : client,
                simulationReason,
                comparison,
                spender: params.approvalSpender,
                signal,
              });
            }
            if (simulationReason || !usable(quote, minimumOutput))
              return { ...quote, simulation: null, simulationReason, preview };
            try {
              const captured =
                comparison && quote.success
                  ? captureSwapSimulation(
                      client,
                      { ...quote.txData, from: swap.swapperAccount },
                      comparison
                    )
                  : undefined;
              const simulated = await simulateQuote({
                client: captured?.client ?? client,
                swap,
                quote,
              });
              const simulation = simulated.simulation;
              if (simulation.success && simulation.outputAmount < minimumOutput)
                return {
                  ...quote,
                  simulation: {
                    success: false,
                    error: new Error("Simulated output is below the requested amount"),
                  },
                  simulationReason: null,
                  preview: false,
                };
              return {
                ...quote,
                simulation,
                simulationReason: null,
                preview,
                ...(captured &&
                  simulation.success && {
                    compareAccessList: () => captured.compare(simulation.gasUsed),
                  }),
              };
            } catch (error) {
              return {
                ...quote,
                simulation: {
                  success: false,
                  error: error instanceof Error ? error : new Error(String(error)),
                },
                simulationReason: null,
                preview: false,
              };
            }
          },
        })
      )
    : [];
  if (indicativePrice)
    quotes.push({ ...(await indicativePrice), simulation: null, simulationReason, preview: true });
  for (const quote of (await flashprofits) ?? []) {
    const walletSimulation = quote.success ? quote.walletSimulation : undefined;
    const walletSimulationError =
      quote.success && "walletSimulationError" in quote ? quote.walletSimulationError : undefined;
    quotes.push({
      ...quote,
      preview,
      simulation: walletSimulation
        ? { success: true, ...walletSimulation }
        : walletSimulationError
          ? { success: false, error: walletSimulationError }
          : null,
      simulationReason: walletSimulation
        ? null
        : (simulationReason ?? "Wallet simulation is unavailable for this quote."),
    });
  }
  const routeBlocks = new Map<PricedQuote, BlockDetails[]>();
  const failures: ProviderFailure[] =
    exactOutput === null
      ? []
      : requested
          .filter((provider) => !tradeConfig.aggregators.includes(provider))
          .map((provider) => ({
            provider: provider.name(),
            stage: "quote",
            error: {
              name: "ExactOutputUnavailable",
              message: "Exact Output is unavailable for this provider.",
              code: "EXACT_OUTPUT_UNAVAILABLE",
              details: null,
              cause: null,
            },
          }));
  for (const quote of quotes) {
    if (!blocklist || !quote.success) continue;
    const blocks = blocklist.findAll(params.chainId, [
      params.from,
      params.to,
      ...(quote.route?.nodes.map((node) => node.address) ?? []),
      ...(quote.route?.edges.flatMap((edge) => [edge.source, edge.target]) ?? []),
    ]);
    const first = blocks[0];
    if (!first) continue;
    routeBlocks.set(quote, blocks);
    if (tokenSafetyFilter) {
      failures.push({
        provider: quote.provider,
        stage: "quote",
        error: {
          name: "BlockedToken",
          message: "Route includes a token blocked by " + first.blockSource + ".",
          code: "TOKEN_BLOCKED",
          cause: null,
          details: blocks,
        },
      });
    }
  }
  const approvalGas = createApprovalGasEstimator(client, swap.inputToken, swap.swapperAccount);
  const results = await Promise.all(
    quotes
      .filter(
        (quote): quote is PricedQuote & (SuccessfulQuote | ZeroXPrice | FlashprofitsPrice) =>
          usable(quote, minimumOutput) &&
          quote.simulation?.success !== false &&
          (exactOutput === null || (quote.success && quote.outputAmount === exactOutput)) &&
          !(tokenSafetyFilter && routeBlocks.has(quote))
      )
      .map(async (quote): Promise<QuoteResult> => {
        const input =
          exactOutput !== null && quote.simulation?.success && "walletSimulation" in quote
            ? (quote.walletSimulation?.inputAmount ?? quote.inputAmount)
            : quote.inputAmount;
        const [quoteBlock, approvalGasUsed, accessListComparison] = await Promise.all([
          metadata.quoteBlock(pricingBlockNumber(quote)),
          ("walletSimulation" in quote || "walletExecution" in quote) && quote.simulation?.success
            ? quote.simulation.approvalGasUsed
            : quote.preview || (!("txData" in quote) && !("approval" in quote))
              ? null
              : approvalGas(quote, quote.maxInputAmount ?? ("txData" in quote ? undefined : input)),
          quote.compareAccessList?.(),
        ]);
        const execution =
          "walletExecution" in quote
            ? (quote.walletExecution ?? null)
            : params.sender && !quote.preview && "txData" in quote && quote.simulation?.success
              ? {
                  to: quote.txData.to,
                  data: quote.txData.data,
                  value: (quote.txData.value ?? 0n).toString(),
                  approval: isNativeToken(swap.inputToken) ? null : (quote.approval ?? null),
                }
              : null;
        const selectedList = accessListComparison?.selected;
        return {
          chainId: params.chainId,
          from: params.from,
          from_symbol: fromSymbol,
          to: params.to,
          to_symbol: toSymbol,
          amount: params.amount,
          mode: params.mode,
          input_amount: formatUnits(input, inputDecimals),
          output_amount: formatUnits(
            quote.simulation?.success ? quote.simulation.outputAmount : quote.outputAmount,
            outputDecimals
          ),
          input_amount_raw: input.toString(),
          quoted_output_amount: formatUnits(quote.outputAmount, outputDecimals),
          quoted_output_amount_raw: quote.outputAmount.toString(),
          output_amount_raw: (quote.simulation?.success
            ? quote.simulation.outputAmount
            : quote.outputAmount
          ).toString(),
          ...("maxInputAmount" in quote &&
            quote.maxInputAmount !== undefined && {
              max_input_amount: formatUnits(quote.maxInputAmount, inputDecimals),
              max_input_amount_raw: quote.maxInputAmount.toString(),
            }),
          slippage_bps: params.slippageBps,
          provider: quote.provider,
          ...(quoteBlock && { quote_block: quoteBlock }),
          sender: quote.preview ? null : (params.sender ?? null),
          simulation_status: quote.simulation ? "succeeded" : "not_run",
          simulation_reason: quote.simulationReason,
          execution:
            execution && selectedList ? { ...execution, access_list: selectedList } : execution,
          ...("wallet_setup" in quote && { wallet_setup: quote.wallet_setup }),
          ...("wallet_setup_error" in quote && { wallet_setup_error: quote.wallet_setup_error }),
          route: quote.route ?? null,
          ...(routeBlocks.has(quote) ? { blocked_tokens: routeBlocks.get(quote) } : {}),
          gas_used:
            quote.simulation?.success && quote.simulation.gasUsed && quote.simulation.gasUsed > 0n
              ? selectedList && accessListComparison
                ? accessListComparison.comparison.with_access_list_gas
                : quote.simulation.gasUsed.toString()
              : null,
          ...(compareWalletGas && {
            access_list_comparison: accessListComparison?.comparison ?? null,
          }),
          gas_price_gwei: null,
          approval_gas_used: approvalGasUsed?.toString() ?? null,
          ...("setupGasUsed" in quote && {
            setup_gas_used: quote.setupGasUsed?.toString() ?? null,
            setup_gas_cost_native: null,
            setup_gas_cost_usd: null,
          }),
          approval_gas_cost_native: null,
          native_currency: getNativeAsset(params.chainId).symbol,
          gas_cost_native: null,
          trade_value_native: null,
          net_value_native: null,
          gas_cost_usd: null,
          approval_gas_cost_usd: null,
          trade_value_usd: null,
          net_value_usd: null,
        };
      })
  );
  for (const quote of quotes) {
    if (tokenSafetyFilter && routeBlocks.has(quote)) continue;
    const failed = quote.simulation?.success === false ? quote.simulation : null;
    if (!failed && usable(quote, minimumOutput)) continue;
    if (failed) {
      // A provider can offer an alternative that passed simulation.
      if (results.some((result) => result.provider === quote.provider)) continue;
      if (failures.some((failure) => failure.provider === quote.provider)) continue;
      const message = redactText(failed.error.message);
      failures.push({
        provider: quote.provider,
        stage: "simulation",
        error: {
          name: "SimulationError",
          message: message.includes("Simulation reverted on the following calls")
            ? "The simulated transaction reverted. Refresh quotes to retry."
            : message,
          code: null,
          cause: null,
          details: null,
        },
      });
      continue;
    }
    const error = quote.success ? new Error("Output is below the requested amount") : quote.error;
    const diagnostic =
      error && typeof error === "object" ? (error as unknown as Record<string, unknown>) : {};
    failures.push({
      provider: quote.provider,
      stage: "quote",
      error: {
        name: redactText(typeof diagnostic.name === "string" ? diagnostic.name : "Error"),
        message: redactText(
          typeof diagnostic.message === "string" ? diagnostic.message : String(error)
        ),
        code:
          typeof diagnostic.code === "string"
            ? redactText(diagnostic.code)
            : typeof diagnostic.code === "number"
              ? diagnostic.code
              : null,
        cause: redact(diagnostic.cause) ?? null,
        details: redact(diagnostic.details) ?? null,
      },
    });
    logger.debug({ provider: quote.provider, minimumOutput, error }, "Provider quote failed");
  }
  return { results, failures, account: swap.swapperAccount };
}

async function nativeRate(chainId: number, token: string, decimals: number) {
  const native = getNativeAsset(chainId);
  const tokenRaw = 10n ** BigInt(decimals);
  if (isNativeToken(token as Address) || token.toLowerCase() === native.wrapped.toLowerCase()) {
    return { tokenRaw, nativeRaw: 10n ** BigInt(native.decimals) };
  }
  const key = `${chainId}:${token.toLowerCase()}`;
  const cached = rates.get(key);
  if (cached && Date.now() - cached.timestamp < RATE_TTL_MS) return cached;
  try {
    // Reference prices are provider quotes, so they need no fabricated token balance.
    const swap = {
      chainId,
      inputToken: token as Address,
      outputToken: native.wrapped,
      mode: "exactIn" as const,
      inputAmount: tokenRaw,
      slippageBps: 100,
      swapperAccount: PREVIEW_ACCOUNT,
    };
    const indicativePrice = zeroXApiKey
      ? fetchZeroXPrice(zeroXApiKey, swap, config.options.deadlineMs ?? 10_000)
      : null;
    const quotes: ProviderQuote[] = await Promise.all(
      await prepareQuotes({
        config: previewConfig,
        swap,
        mapFn: async (quote) => quote,
      })
    );
    if (indicativePrice) quotes.push(await indicativePrice);
    let nativeRaw = 0n;
    for (const quote of quotes) {
      if (quote.success && quote.outputAmount > nativeRaw) nativeRaw = quote.outputAmount;
    }
    if (nativeRaw === 0n) return null;
    const rate = { tokenRaw, nativeRaw, timestamp: Date.now() };
    rates.set(key, rate);
    return rate;
  } catch (error) {
    logger.debug({ error, chainId, token }, "Native conversion rate unavailable");
    return null;
  }
}

export async function quoteRoutes(
  params: QuoteParams,
  blocklist?: BlockedTokenlistSnapshot,
  tokenSafetyFilter = true,
  signal?: AbortSignal
): Promise<QuoteResponse> {
  const [inputDecimals, outputDecimals, fromSymbol, toSymbol] = await Promise.all([
    getTokenDecimals(params.chainId, params.from),
    getTokenDecimals(params.chainId, params.to),
    getTokenSymbol(params.chainId, params.from),
    getTokenSymbol(params.chainId, params.to),
  ]);
  const native = getNativeAsset(params.chainId);
  const exactOut = params.mode === "exactOut";
  const amountDecimals = exactOut ? outputDecimals : inputDecimals;
  const fractionalDigits = params.amount.split(".")[1]?.replace(/0+$/, "").length ?? 0;
  if (fractionalDigits > amountDecimals) {
    const side = exactOut ? "Output" : "Input";
    throw new InvalidQuoteAmount(`${side} amount has more than ${amountDecimals} decimal places.`);
  }
  // Trade quotes and their reference price do not depend on each other's results.
  const client = getClient(params.chainId);
  const blocks = lookupQuoteBlocks(client);
  const valuation = config.aggregators.length
    ? nativeRate(
        params.chainId,
        exactOut ? params.from : params.to,
        exactOut ? inputDecimals : outputDecimals
      )
    : Promise.resolve(null);
  const [{ results, failures, account }, usdPrices, gas] = await Promise.all([
    requestQuotes(
      params,
      { inputDecimals, outputDecimals, fromSymbol, toSymbol, ...blocks },
      blocklist,
      tokenSafetyFilter,
      signal
    ),
    getQuoteUsdPrices(params.chainId, params.from, params.to),
    blocks.reference.then((head) => getGasPriceWithCache(params.chainId, client, head?.number)),
  ]);
  // Failed trades have no amounts to value. Do not delay their response for a reference quote.
  const rate = results.length ? await valuation : null;
  const values = new Map<QuoteResult, bigint>();
  for (const quote of results) {
    quote.gas_price_gwei = gas.gasPriceGwei;
    const approvalCost =
      quote.approval_gas_used !== null && gas.gasPriceWei !== null
        ? BigInt(quote.approval_gas_used) * gas.gasPriceWei
        : null;
    if (quote.wallet_setup && quote.setup_gas_used != null && gas.gasPriceWei !== null) {
      const setupCost = BigInt(quote.setup_gas_used) * gas.gasPriceWei;
      quote.setup_gas_cost_native = formatUnits(setupCost, native.decimals);
    }
    const cost =
      quote.gas_used !== null && gas.gasPriceWei !== null && approvalCost !== null
        ? BigInt(quote.gas_used) * gas.gasPriceWei + approvalCost
        : null;
    const amount = BigInt(exactOut ? quote.input_amount_raw : quote.output_amount_raw);
    const value = rate ? (amount * rate.nativeRaw) / rate.tokenRaw : null;
    quote.gas_cost_native = cost === null ? null : formatUnits(cost, native.decimals);
    quote.approval_gas_cost_native =
      approvalCost === null ? null : formatUnits(approvalCost, native.decimals);
    quote.trade_value_native = value === null ? null : formatUnits(value, native.decimals);
    if (cost !== null && rate !== null) {
      const numerator = amount * rate.nativeRaw;
      const gasNumerator = cost * rate.tokenRaw;
      const net = exactOut ? numerator + gasNumerator : numerator - gasNumerator;
      values.set(quote, net);
      quote.net_value_native = formatUnits(net / rate.tokenRaw, native.decimals);
    }
  }
  // Use a single comparable basis for every route, preserving configuration order on ties.
  // Simulation gas alone does not supply comparable rollup posting/operator fees.
  const completeGas = ![10, 8453, 42161].includes(params.chainId);
  const verified = results.filter((quote) => quote.simulation_status === "succeeded");
  const hasComparableGas = completeGas && verified.some((quote) => values.has(quote));
  const adjusted =
    completeGas && verified.length > 0 && verified.every((quote) => values.has(quote));
  const order = new Map<string, number>(
    config.aggregators.map((provider, index) => [provider.name(), index])
  );
  results.sort((a, b) => (order.get(a.provider) ?? Infinity) - (order.get(b.provider) ?? Infinity));
  const field = exactOut ? "input_amount_raw" : "output_amount_raw";
  const value = (quote: QuoteResult) =>
    adjusted && quote.simulation_status === "succeeded"
      ? (values.get(quote) ?? BigInt(quote[field]))
      : BigInt(quote[field]);
  results.sort((a, b) => {
    const verification =
      Number(b.simulation_status === "succeeded") - Number(a.simulation_status === "succeeded");
    if (verification) return verification;
    const left = value(a),
      right = value(b);
    return left === right ? 0 : (left < right ? -1 : 1) * (exactOut ? 1 : -1);
  });
  // Alternatives use the same ranking and filtering as every other quote.
  // Publish only the highest-ranked candidate for a provider.
  const shown = new Set<string>();
  const bestResults = results.filter((quote) => {
    if (shown.has(quote.provider)) return false;
    shown.add(quote.provider);
    return true;
  });
  // Display conversion never participates in ranking or transaction readiness.
  const conversion = nativeUsdConversion(usdPrices.native);
  for (const quote of results) {
    quote.defillama_price_check = compareDefiLlamaPrice(quote, usdPrices.input, usdPrices.output);
    quote.gas_cost_usd = nativeToUsd(quote.gas_cost_native, conversion);
    quote.approval_gas_cost_usd = nativeToUsd(quote.approval_gas_cost_native, conversion);
    if (quote.wallet_setup) {
      quote.setup_gas_cost_usd = nativeToUsd(quote.setup_gas_cost_native ?? null, conversion);
    }
    quote.trade_value_usd = nativeToUsd(quote.trade_value_native, conversion);
    quote.net_value_usd =
      adjusted && quote.simulation_status === "succeeded"
        ? nativeToUsd(quote.net_value_native, conversion)
        : null;
  }
  const recommendation = (params.sender ? verified.length > 0 : results.length > 0)
    ? (results[0]?.provider ?? null)
    : null;
  return {
    quotes: bestResults,
    failures: params.provider
      ? failures.filter((failure) => failure.provider === params.provider)
      : failures,
    recommendation,
    recommendation_basis: !recommendation ? "none" : adjusted ? "gas_adjusted" : "raw_amount",
    ...(hasComparableGas &&
      rate && {
        gas_adjusted_rate: {
          native_raw_per_token: rate.nativeRaw.toString(),
          native_decimals: native.decimals,
          token_decimals: exactOut ? inputDecimals : outputDecimals,
        },
      }),
    recommendation_reason:
      results.length === 0 && !failures.some((failure) => failure.stage === "simulation")
        ? "No provider returned a successful quote."
        : verified.length === 0
          ? params.approvalOnly
            ? "Approval costs only. Refresh with enough sell tokens to simulate swaps."
            : params.sender
              ? "No verified route. No route simulated successfully for this wallet."
              : "Best quoted price — preview. Connect a wallet to simulate."
          : adjusted
            ? `${exactOut ? "Lowest input plus estimated gas" : "Highest output after estimated gas"} in ${native.symbol}, including required trade approvals. Wallet setup costs are shown separately. Equal values use provider configuration order.`
            : `Comparing simulated wallet routes by raw ${exactOut ? "input" : "output"} amounts because comparable gas or conversion data is unavailable. Equal values use provider configuration order.`,
    simulation_basis: "wallet_balance",
    simulation_account: account,
    wallet_readiness: "unchecked",
    gas_price_gwei: gas.gasPriceGwei,
    native_currency: native.symbol,
    usd_conversion: conversion,
    mode: params.mode,
  };
}
