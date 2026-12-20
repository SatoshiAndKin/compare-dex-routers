import { clearTimeout, setTimeout } from "node:timers";
import { isNativeToken, type SwapParams } from "@spandex/core";
import {
  encodeFunctionData,
  maxUint160,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { z } from "zod";
import type { QuoteResult } from "./quote-response.js";
import {
  FlashprofitsSetupError,
  flashprofitsRouteSetups,
  flashprofitsTransaction,
  flashprofitsWallet,
  type ExecutionWallet,
  type WalletBinding,
} from "./flashprofits-wallet.js";
import { simulateFlashprofitsTrade } from "./flashprofits-simulation.js";
import {
  captureSwapSimulation,
  type AccessListComparisonOptions,
  type AccessListResult,
} from "./access-list-comparison.js";
import { logger } from "./logger.js";
import { recordFlashprofitsRequest } from "./metrics.js";

export const veloraProvider = "velora";

const providers = {
  electric: "Flashprofits Electric",
  direct: "Flashprofits Direct",
  velora: veloraProvider,
} as const;
type Strategy = keyof typeof providers;
type Provider = (typeof providers)[Strategy];
type WalletSetup = NonNullable<QuoteResult["wallet_setup"]>;
function executionWallet(wallet?: WalletBinding | null): ExecutionWallet | undefined {
  if (wallet?.kind === "executor" || wallet?.kind === "delegation") return wallet;
  return wallet?.kind === "setup" ? wallet.planned?.wallet : undefined;
}

const address = z.custom<Address>(
  (value) => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value)
);
const bytes = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x(?:[0-9a-f]{2})*$/i.test(value)
);
const amount = z.string().regex(/^\d{1,78}$/);
const routeHash = z.string().regex(/^0x[0-9a-f]{64}$/i);
const walletExecution = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("direct"),
    wallet: address,
    deadlineTimestamp: z.number().int().positive(),
    transaction: z.object({
      to: address,
      data: bytes,
      value: amount,
      approval: z.object({ token: address, spender: address }).nullable(),
      permit2: address.optional(),
    }),
  }),
  z.object({ kind: z.literal("amountFlow"), routeId: routeHash, guarded: z.boolean().optional() }),
  z.object({ kind: z.literal("indicative") }),
]);
const candidateRoute = z.object({
  inputAmount: amount,
  outputAmount: amount,
  maxInputAmount: amount.optional(),
  deadlineBlock: z.number().int().positive().optional(),
  nodes: z.array(z.object({ token: address })),
  legs: z
    .array(
      z.object({
        inputToken: address,
        outputToken: address,
        inputAmount: amount,
        source: z.string(),
      })
    )
    .min(1),
  walletExecution: walletExecution.optional(),
  execution: z
    .object({
      account: address,
      plan: bytes,
      nativeExecutionCost: amount,
      requiredContracts: z.array(address).optional(),
      approvals: z.array(z.object({ token: address, spender: address })),
    })
    .nullish(),
});
const routeResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable"), reason: z.string() }),
  z.object({
    status: z.literal("quoted"),
    route: candidateRoute.extend({ alternatives: z.array(candidateRoute).max(2).optional() }),
  }),
]);
const responseSchema = z.object({
  blockNumber: z.number().int().positive(),
  blockHash: routeHash,
  electric: routeResult,
  direct: routeResult,
  velora: routeResult.optional(),
});

export type FlashprofitsPrice<QuoteProvider extends string = Provider> = {
  success: true;
  provider: QuoteProvider;
  inputAmount: bigint;
  outputAmount: bigint;
  maxInputAmount?: bigint;
  pricingBlockNumber?: bigint;
  route: QuoteResult["route"];
  wallet_setup?: WalletSetup;
  setupGasUsed?: bigint | null;
  wallet_setup_error?: string;
  walletExecution?: NonNullable<QuoteResult["execution"]>;
  walletSimulationError?: Error;
  compareAccessList?: () => Promise<AccessListResult | null>;
  walletSimulation?: {
    gasUsed: bigint;
    approvalGasUsed: bigint;
    outputAmount: bigint;
    inputAmount?: bigint;
  };
};
export type FlashprofitsFailure = { success: false; provider: Provider; error: Error };

async function price(
  provider: Provider,
  result: z.infer<typeof routeResult>,
  swap: SwapParams,
  client: PublicClient | undefined,
  wallet: WalletBinding | null | undefined,
  estimateSetup: (step: WalletSetup) => Promise<bigint | null>,
  comparison?: AccessListComparisonOptions
): Promise<FlashprofitsPrice | FlashprofitsFailure> {
  if (result.status === "unavailable") {
    const reason =
      provider === providers.direct && result.reason.toLowerCase() === "no route"
        ? "No single-hop route"
        : result.reason;
    return { success: false, provider, error: new Error(reason) };
  }
  const { nodes, legs } = result.route;
  const inputAmount = BigInt(result.route.inputAmount);
  const outputAmount = BigInt(result.route.outputAmount);
  const targetOutput = swap.mode === "targetOut";
  const { maxInputAmount: cap, deadlineBlock } = result.route;
  const maxInputAmount = cap === undefined ? undefined : BigInt(cap);
  const expectedCap = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
  const matches = targetOutput
    ? outputAmount === swap.outputAmount &&
      maxInputAmount === expectedCap &&
      deadlineBlock !== undefined
    : inputAmount === swap.inputAmount;
  if (!matches || inputAmount === 0n || outputAmount === 0n)
    return {
      success: false,
      provider,
      error: new Error("Flashprofits returned incorrect amounts"),
    };
  const quote: FlashprofitsPrice = {
    success: true,
    provider,
    inputAmount,
    outputAmount,
    ...(targetOutput && { maxInputAmount }),
    route: {
      nodes: nodes.map(({ token }) => ({ address: token })),
      edges: legs.map((leg) => ({
        source: leg.inputToken,
        target: leg.outputToken,
        key: leg.source,
        value: Number(leg.inputAmount),
      })),
    },
  };
  const direct =
    result.route.walletExecution?.kind === "direct" ? result.route.walletExecution : undefined;
  if (!direct && wallet?.kind === "blocked") return { ...quote, wallet_setup_error: wallet.reason };
  const setup =
    !direct && wallet?.kind === "setup" ? [...(wallet.planned?.steps ?? [wallet.action])] : [];
  const account = executionWallet(wallet);
  const plan = result.route.execution;
  if (
    !client ||
    (!direct && (!account || !plan || plan.account.toLowerCase() !== account.account.toLowerCase()))
  )
    return setupOnly(quote, setup[0], estimateSetup);
  const guardedPlan = plan?.plan.startsWith("0x04") ?? false;
  if (!direct && ((targetOutput && !guardedPlan) || (guardedPlan && !account?.interpreter)))
    return {
      ...quote,
      wallet_setup_error: "Flashprofits did not return a guarded execution plan.",
    };
  if (plan && !direct) {
    try {
      setup.push(...(await flashprofitsRouteSetups(client, plan.requiredContracts ?? [])));
    } catch (error) {
      return { ...quote, wallet_setup_error: setupError(error) };
    }
  }
  try {
    const nativeExecutionCost = direct ? 0n : BigInt(plan?.nativeExecutionCost ?? "0");
    const funding = maxInputAmount ?? inputAmount;
    const venue = direct ? await venueTransaction(client, swap, direct, funding) : undefined;
    const tx = direct
      ? venue?.transaction
      : account &&
        plan &&
        flashprofitsTransaction(
          account,
          swap,
          funding,
          nativeExecutionCost,
          plan.plan,
          deadlineBlock === undefined ? undefined : BigInt(deadlineBlock)
        );
    if (!tx) return quote;
    const captured = comparison
      ? captureSwapSimulation(client, { ...tx, from: swap.swapperAccount }, comparison)
      : undefined;
    const simulationStarted = performance.now();
    const simulation = await simulateFlashprofitsTrade({
      client: captured?.client ?? client,
      swap,
      tx,
      inputAmount: funding,
      outputAmount,
      nativeExecutionCost,
      venueDirect: Boolean(direct),
      allowIntermediateRefunds: !direct,
      assets: nodes.map(({ token }) => token),
      approvals: direct ? [] : (plan?.approvals ?? []),
      setup: setup.map(({ to, data }) => ({ to: to as Address, data: data as Hex })),
      ...(venue?.permit && { permit2Setup: venue.permit.routerApproval }),
    });
    logger.debug(
      { provider, durationMs: performance.now() - simulationStarted },
      "Flashprofits wallet simulation completed"
    );
    const priced = {
      ...quote,
      ...(captured && { compareAccessList: () => captured.compare(simulation.gasUsed) }),
      walletSimulation: {
        gasUsed: simulation.gasUsed,
        approvalGasUsed: simulation.approvalGasUsed,
        outputAmount: simulation.received,
        inputAmount: simulation.sent,
      },
    };
    if (venue?.permit && tx.approval) {
      const { routerApproval, expiresAt, venueSpender } = venue.permit;
      const step = simulation.approvalReset
        ? "reset"
        : simulation.approvalGasUsed > 0n
          ? "token"
          : "router";
      const next =
        step === "router"
          ? routerApproval
          : {
              to: tx.approval.token,
              data: encodeFunctionData({
                abi: tokenApprovalAbi,
                functionName: "approve",
                args: [permit2Address, step === "reset" ? 0n : funding],
              }),
            };
      return {
        ...priced,
        wallet_setup: {
          ...next,
          contract: {
            kind: "permit2",
            step,
            token: tx.approval.token,
            spender: venueSpender,
            amount: funding.toString(),
            deadline: expiresAt,
          },
        },
        setupGasUsed: simulation.setupGasUsed,
      };
    }
    if (setup[0])
      return { ...priced, wallet_setup: setup[0], setupGasUsed: simulation.setupGasUsed };
    return {
      ...priced,
      walletExecution: {
        ...tx,
        value: tx.value.toString(),
        ...(direct
          ? { deadline_timestamp: direct.deadlineTimestamp }
          : deadlineBlock === undefined
            ? {}
            : { deadline_block: deadlineBlock }),
        ...(simulation.approvalReset && { approval_reset: true as const }),
        wallet_simulation: {
          effects: simulation.effects,
          gas: simulation.gas.toString(),
          gas_price: simulation.gasPrice.toString(),
        },
      },
    };
  } catch (error) {
    logger.debug({ provider, error }, "Flashprofits wallet simulation failed");
    return setupOnly(
      {
        ...quote,
        walletSimulationError: error instanceof Error ? error : new Error(String(error)),
      },
      setup[0],
      estimateSetup
    );
  }
}

async function setupOnly(
  quote: FlashprofitsPrice,
  next: WalletSetup | undefined,
  estimate: (step: WalletSetup) => Promise<bigint | null>
): Promise<FlashprofitsPrice> {
  return next ? { ...quote, wallet_setup: next, setupGasUsed: await estimate(next) } : quote;
}

function setupError(error: unknown): string {
  if (error instanceof FlashprofitsSetupError) return error.message;
  logger.debug({ error }, "Flashprofits setup check failed");
  return "Flashprofits setup could not be verified. Refresh quotes to try again.";
}

const tokenApprovalAbi = parseAbi(["function approve(address spender,uint256 amount)"]);
const permit2Abi = parseAbi([
  "function approve(address token,address spender,uint160 amount,uint48 expiration)",
  "function allowance(address owner,address token,address spender) view returns (uint160 amount,uint48 expiration,uint48 nonce)",
]);
const permit2Address = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const v4DirectRouter = "0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca";

async function venueTransaction(
  client: PublicClient,
  swap: SwapParams,
  direct: Extract<z.infer<typeof walletExecution>, { kind: "direct" }>,
  funding: bigint
) {
  const { wallet, deadlineTimestamp, transaction } = direct;
  const { to, data, approval, permit2 } = transaction;
  const value = BigInt(transaction.value);
  const native = isNativeToken(swap.inputToken);
  if (
    wallet.toLowerCase() !== swap.swapperAccount.toLowerCase() ||
    to === zeroAddress ||
    data.length < 10 ||
    value !== (native ? funding : 0n) ||
    (native
      ? approval !== null
      : !approval ||
        approval.token.toLowerCase() !== swap.inputToken.toLowerCase() ||
        approval.spender === zeroAddress)
  )
    throw new Error("Invalid Flashprofits venue transaction");
  const [code, head] = await Promise.all([client.getCode({ address: to }), client.getBlock()]);
  if (!code || code === "0x") throw new Error("Flashprofits venue is unavailable");
  if (head.timestamp >= BigInt(deadlineTimestamp))
    throw new Error("Flashprofits venue quote expired");
  if (permit2) {
    if (
      native ||
      !approval ||
      approval.spender.toLowerCase() !== permit2Address ||
      permit2.toLowerCase() !== permit2Address ||
      to.toLowerCase() !== v4DirectRouter ||
      swap.chainId !== 1 ||
      funding > maxUint160 ||
      deadlineTimestamp > 2 ** 48 - 1
    )
      throw new Error("Invalid Flashprofits Permit2 approval");
    const [amount, expiration] = await client.readContract({
      address: permit2,
      abi: permit2Abi,
      functionName: "allowance",
      args: [wallet, approval.token, to],
    });
    if (amount < funding || BigInt(expiration) < BigInt(deadlineTimestamp)) {
      // Leave time to confirm permission and refresh the swap quote.
      const expiresAt = Number(head.timestamp + 120n);
      return {
        transaction: { to, data, value, approval },
        permit: {
          routerApproval: {
            to: permit2Address as Address,
            data: encodeFunctionData({
              abi: permit2Abi,
              functionName: "approve",
              args: [approval.token, to, funding, expiresAt],
            }),
          },
          venueSpender: to,
          expiresAt,
        },
      };
    }
  } else if (approval && approval.spender.toLowerCase() !== to.toLowerCase()) {
    throw new Error("Unexpected spender for the Flashprofits venue");
  }
  return { transaction: { to, data, value, approval } };
}

class StagedRouteUnavailable extends Error {}

function canRefreshStagedRoute(body: unknown): boolean {
  const error = z
    .object({ code: z.string().optional(), error: z.string().optional() })
    .safeParse(body);
  return (
    error.success &&
    (error.data.code === "retiredHead" ||
      error.data.code === "stagedRouteUnavailable" ||
      error.data.error === "price graph is awaiting a canonical replacement")
  );
}

async function requestFlashprofitsQuote(url: URL, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal,
    });
  } catch (error) {
    recordFlashprofitsRequest(
      signal?.aborted
        ? "cancelled"
        : error instanceof Error && error.name === "TimeoutError"
          ? "timeout"
          : "network_error"
    );
    throw error;
  }
  recordFlashprofitsRequest(response.status);
  if (!response.ok) {
    if (
      url.searchParams.has("executeRoute") &&
      (response.status === 503 || response.status === 409) &&
      canRefreshStagedRoute(await response.json().catch(() => undefined))
    )
      throw new StagedRouteUnavailable("Flashprofits staged route is unavailable");
    throw new Error(`Flashprofits request failed with status ${response.status}`);
  }
  const result = responseSchema.safeParse(await response.json());
  if (!result.success) throw new Error("Flashprofits returned an invalid quote response");
  return result.data;
}

export async function fetchFlashprofitsPrices(
  baseUrl: string,
  swap: SwapParams,
  signal?: AbortSignal,
  client?: PublicClient,
  maxHops?: number,
  onlyProvider?: Provider,
  approvalSpender?: string,
  comparison?: AccessListComparisonOptions
): Promise<Array<FlashprofitsPrice | FlashprofitsFailure>> {
  try {
    const resolveWallet = (guarded = swap.mode === "targetOut") =>
      client &&
      Promise.resolve()
        .then(() => flashprofitsWallet(client, swap.swapperAccount, guarded))
        .catch((error: unknown): WalletBinding => ({ kind: "blocked", reason: setupError(error) }));
    let guardedLookup: ReturnType<typeof resolveWallet>;
    const guardedWallet = () => (guardedLookup ??= resolveWallet(true));
    const matchesSpender = (wallet: WalletBinding | undefined) =>
      executionWallet(wallet)?.account.toLowerCase() === approvalSpender?.toLowerCase();
    const resolveInitialWallet = async () => {
      const binding = await resolveWallet();
      if (approvalSpender && swap.mode === "exactIn" && !matchesSpender(binding)) {
        const fallback = await guardedWallet();
        if (matchesSpender(fallback)) return fallback;
      }
      return binding;
    };
    const walletLookup =
      client && (approvalSpender || !onlyProvider || onlyProvider === providers.electric)
        ? resolveInitialWallet()
        : undefined;
    let accountWait: ReturnType<typeof setTimeout> | undefined;
    const wallet =
      walletLookup &&
      (await (
        approvalSpender
          ? walletLookup
          : Promise.race([
              walletLookup,
              new Promise<undefined>((resolve) => {
                accountWait = setTimeout(() => resolve(undefined), 40);
              }),
            ])
      ).finally(() => clearTimeout(accountWait)));
    const account = executionWallet(wallet);
    const quotedAccount =
      account &&
      (!approvalSpender || account.account.toLowerCase() === approvalSpender.toLowerCase())
        ? account
        : undefined;
    signal?.throwIfAborted();
    const url = new URL("/api/v2/swap-quote", baseUrl);
    url.searchParams.set("inputToken", swap.inputToken);
    url.searchParams.set("outputToken", swap.outputToken);
    if (swap.mode === "targetOut") {
      url.searchParams.set("outputAmount", String(swap.outputAmount));
      url.searchParams.set("slippageBps", String(swap.slippageBps));
    } else {
      url.searchParams.set("inputAmount", String(swap.inputAmount));
    }
    if (onlyProvider === providers.velora) url.searchParams.set("provider", "velora");
    if (maxHops !== undefined) url.searchParams.set("maxHops", String(maxHops));
    if (quotedAccount) url.searchParams.set("executionAccount", quotedAccount.account);
    if (client) {
      if (approvalSpender) url.searchParams.set("walletSpender", approvalSpender);
      url.searchParams.set("walletExecution", "true");
      if (swap.mode === "exactIn") url.searchParams.set("guardedAero", "true");
      url.searchParams.set("walletOwner", swap.swapperAccount);
      url.searchParams.set("slippageBps", String(swap.slippageBps));
    }
    const quoteStarted = performance.now();
    const result = await requestFlashprofitsQuote(url, signal);
    logger.debug({ durationMs: performance.now() - quoteStarted }, "Flashprofits quote received");
    const estimates = new Map<string, Promise<bigint | null>>();
    const estimateSetup = (step: WalletSetup) => {
      const key = `${step.to}:${step.data}`;
      let estimate = estimates.get(key);
      if (!estimate) {
        estimate = Promise.resolve()
          .then(() =>
            client?.estimateGas({
              account: swap.swapperAccount,
              to: step.to as Address,
              data: step.data as Hex,
            })
          )
          .then((gas) => (gas && gas > 0n ? gas : null))
          .catch(() => null);
        estimates.set(key, estimate);
      }
      return estimate;
    };
    const strategies =
      onlyProvider === providers.velora
        ? (["velora"] as const)
        : (["electric", "direct"] as const).filter(
            (strategy) => !onlyProvider || providers[strategy] === onlyProvider
          );
    const flowWallet = client ? (wallet ?? walletLookup) : undefined;
    const evaluated = await Promise.all(
      strategies.map(async (strategy) => {
        const initial = result[strategy] ?? { status: "unavailable" as const, reason: "No route" };
        const evaluate = async (
          candidate: z.infer<typeof routeResult>,
          source: z.infer<typeof responseSchema>,
          allowRefresh: boolean,
          candidateSignal?: AbortSignal
        ): Promise<FlashprofitsPrice | FlashprofitsFailure> => {
          let route = candidate;
          let pricingBlockNumber = source.blockNumber;
          let binding: WalletBinding | undefined;
          if (
            client &&
            route.status === "quoted" &&
            (route.route.walletExecution?.kind === "amountFlow" || route.route.execution != null)
          ) {
            const bindingFor = async (candidate: z.infer<typeof candidateRoute>) => {
              const guarded =
                (candidate.walletExecution?.kind === "amountFlow" &&
                  candidate.walletExecution.guarded) ||
                candidate.execution?.plan.startsWith("0x04");
              if (swap.mode === "exactIn" && guarded) return guardedWallet();
              return flowWallet ?? resolveWallet();
            };
            binding = await bindingFor(route.route);
            const execution = executionWallet(binding);
            if (execution && route.route.walletExecution?.kind === "amountFlow") {
              const request = new URL(url);
              if (approvalSpender) {
                request.searchParams.set("executionAccount", execution.account);
              } else if (swap.mode === "exactIn") {
                // The refreshed route can use a different interpreter.
                request.searchParams.delete("executionAccount");
              } else {
                request.searchParams.set("executionAccount", execution.account);
              }
              const bind = async (
                blockHash: string,
                candidate: z.infer<typeof candidateRoute>
              ): Promise<z.infer<typeof routeResult> | undefined> => {
                if (candidate.walletExecution?.kind !== "amountFlow") return undefined;
                binding = await bindingFor(candidate);
                const account = executionWallet(binding);
                if (!account || (approvalSpender && !matchesSpender(binding))) return undefined;
                const staged = new URL(request);
                staged.searchParams.set("executionAccount", account.account);
                staged.searchParams.set("quoteBlockHash", blockHash);
                staged.searchParams.set("executeRoute", candidate.walletExecution.routeId);
                const next = await requestFlashprofitsQuote(staged, candidateSignal);
                const selected = next[strategy];
                const plan = selected?.status === "quoted" ? selected.route.execution : undefined;
                if (!plan || next.blockHash !== blockHash) return undefined;
                const expectsGuarded =
                  swap.mode === "targetOut" || candidate.walletExecution.guarded;
                if (!plan.plan.startsWith("0x04")) return expectsGuarded ? undefined : selected;
                // A verified proxy can select a guarded interpreter when the plan is bound.
                // The route setup check verifies that required interpreter before simulation.
                const boundInterpreter = account.interpreter?.toLowerCase();
                const requiresBoundInterpreter = plan.requiredContracts?.some(
                  (contract) => contract.toLowerCase() === boundInterpreter
                );
                return expectsGuarded || requiresBoundInterpreter ? selected : undefined;
              };
              try {
                let selected = route.route.execution
                  ? route
                  : await bind(source.blockHash, route.route).catch((error: unknown) => {
                      if (error instanceof StagedRouteUnavailable) return undefined;
                      throw error;
                    });
                if (!selected && allowRefresh) {
                  candidateSignal?.throwIfAborted();
                  const fresh = await requestFlashprofitsQuote(request, candidateSignal);
                  const candidate = fresh[strategy];
                  if (candidate?.status === "quoted") {
                    startAlternatives(fresh, candidate);
                    selected = candidate;
                    if (
                      !candidate.route.execution &&
                      candidate.route.walletExecution?.kind === "amountFlow"
                    ) {
                      selected = await bind(fresh.blockHash, candidate.route);
                    } else if (candidate.route.execution) {
                      binding = await bindingFor(candidate.route);
                    }
                    if (selected) pricingBlockNumber = fresh.blockNumber;
                  }
                }
                if (selected) route = selected;
                else binding = undefined;
              } catch (error) {
                logger.debug(
                  { provider: providers[strategy], error },
                  "Flashprofits plan handoff failed"
                );
                binding = undefined;
              }
            }
          }
          const priced = await price(
            providers[strategy],
            route,
            swap,
            client,
            binding,
            estimateSetup,
            comparison
          );
          if (
            approvalSpender &&
            priced.success &&
            priced.walletExecution?.approval?.spender.toLowerCase() !==
              approvalSpender.toLowerCase()
          ) {
            return {
              success: false,
              provider: providers[strategy],
              error: new Error("The approved spender has no executable quote."),
            };
          }
          return priced.success
            ? { ...priced, pricingBlockNumber: BigInt(pricingBlockNumber) }
            : priced;
        };
        const startAlternatives = (
          source: z.infer<typeof responseSchema>,
          primary: z.infer<typeof routeResult>
        ) => {
          alternatives?.pending.abort();
          const candidates =
            client && primary.status === "quoted" ? (primary.route.alternatives ?? []) : [];
          if (!candidates.length) {
            alternatives = undefined;
            return;
          }
          const pending = new AbortController();
          const candidateSignal = signal
            ? AbortSignal.any([signal, pending.signal])
            : pending.signal;
          const completed: FlashprofitsPrice[] = [];
          const done = Promise.all(
            candidates.map(async (route) => {
              const alternative = await evaluate(
                { status: "quoted", route },
                source,
                false,
                candidateSignal
              );
              if (!candidateSignal.aborted && alternative.success && alternative.walletSimulation)
                completed.push(alternative);
            })
          ).then(() => undefined);
          alternatives = { pending, completed, done };
        };
        let alternatives:
          | { pending: AbortController; completed: FlashprofitsPrice[]; done: Promise<void> }
          | undefined;
        startAlternatives(result, initial);
        try {
          const primary = await evaluate(initial, result, true, signal);
          if (!alternatives) return [primary];
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              alternatives.done,
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, 1_000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          return [primary, ...alternatives.completed];
        } finally {
          alternatives?.pending.abort();
        }
      })
    );
    return evaluated.flat();
  } catch (failure) {
    const error = failure instanceof Error ? failure : new Error(String(failure));
    const failed = onlyProvider ? [onlyProvider] : [providers.electric, providers.direct];
    return failed.map((provider) => ({ success: false, provider, error }));
  }
}
