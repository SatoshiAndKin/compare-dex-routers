import type { SwapParams } from "@spandex/core";
import type { Address, Hex, PublicClient } from "viem";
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
import { logger } from "./logger.js";
import { recordFlashprofitsRequest } from "./metrics.js";

const providers = {
  electric: "Flashprofits Electric",
  direct: "Flashprofits Direct",
  velora: "velora",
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
const routeResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unavailable"), reason: z.string() }),
  z.object({
    status: z.literal("quoted"),
    route: z.object({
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
      execution: z
        .object({
          account: address,
          plan: bytes,
          nativeExecutionCost: amount,
          requiredContracts: z.array(address).optional(),
          approvals: z.array(z.object({ token: address, spender: address })),
        })
        .nullish(),
    }),
  }),
]);
const responseSchema = z.object({
  blockNumber: z.number().int().positive(),
  blockHash: z.string().regex(/^0x[0-9a-f]{64}$/i),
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
  route: QuoteResult["route"];
  wallet_setup?: WalletSetup;
  setupGasUsed?: bigint | null;
  wallet_setup_error?: string;
  walletExecution?: NonNullable<QuoteResult["execution"]>;
  walletSimulationError?: Error;
  walletSimulation?: { gasUsed: bigint; approvalGasUsed: bigint; outputAmount: bigint };
};
export type FlashprofitsFailure = { success: false; provider: Provider; error: Error };

async function price(
  provider: Provider,
  result: z.infer<typeof routeResult>,
  swap: SwapParams,
  client: PublicClient | undefined,
  wallet: WalletBinding | null | undefined,
  estimateSetup: (step: WalletSetup) => Promise<bigint | null>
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
  const strictOutput = swap.mode === "targetOut";
  const { maxInputAmount: cap, deadlineBlock } = result.route;
  const maxInputAmount = cap === undefined ? undefined : BigInt(cap);
  const expectedCap = (inputAmount * BigInt(10_000 + swap.slippageBps) + 9_999n) / 10_000n;
  const matches = strictOutput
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
    ...(strictOutput && { maxInputAmount }),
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
  if (wallet?.kind === "blocked") return { ...quote, wallet_setup_error: wallet.reason };
  const setup = wallet?.kind === "setup" ? [...(wallet.planned?.steps ?? [wallet.action])] : [];
  const account = executionWallet(wallet);
  const plan = result.route.execution;
  if (!account || !plan || !client || plan.account.toLowerCase() !== account.account.toLowerCase())
    return setupOnly(quote, setup[0], estimateSetup);
  if (strictOutput && (!plan.plan.startsWith("0x04") || !account.interpreter))
    return {
      ...quote,
      wallet_setup_error: "Flashprofits did not return a guarded execution plan.",
    };
  try {
    setup.push(...(await flashprofitsRouteSetups(client, plan.requiredContracts ?? [])));
  } catch (error) {
    return { ...quote, wallet_setup_error: setupError(error) };
  }
  try {
    const nativeExecutionCost = BigInt(plan.nativeExecutionCost);
    const funding = maxInputAmount ?? inputAmount;
    const tx = flashprofitsTransaction(
      account,
      swap,
      funding,
      nativeExecutionCost,
      plan.plan,
      deadlineBlock === undefined ? undefined : BigInt(deadlineBlock)
    );
    const simulation = await simulateFlashprofitsTrade({
      client,
      swap,
      tx,
      inputAmount: funding,
      outputAmount,
      nativeExecutionCost,
      strictOutput,
      allowIntermediateRefunds: strictOutput,
      assets: nodes.map(({ token }) => token),
      approvals: plan.approvals,
      setup: setup.map(({ to, data }) => ({ to: to as Address, data: data as Hex })),
    });
    const priced = {
      ...quote,
      walletSimulation: {
        gasUsed: simulation.gasUsed,
        approvalGasUsed: simulation.approvalGasUsed,
        outputAmount: simulation.received,
      },
    };
    if (setup[0])
      return { ...priced, wallet_setup: setup[0], setupGasUsed: simulation.setupGasUsed };
    return {
      ...priced,
      walletExecution: {
        ...tx,
        value: tx.value.toString(),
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

export async function fetchFlashprofitsPrices(
  baseUrl: string,
  swap: SwapParams,
  signal?: AbortSignal,
  client?: PublicClient,
  maxHops?: number,
  onlyProvider?: Provider
): Promise<Array<FlashprofitsPrice | FlashprofitsFailure>> {
  try {
    const wallet =
      client &&
      (await flashprofitsWallet(client, swap.swapperAccount, swap.mode === "targetOut").catch(
        (error: unknown): WalletBinding => ({ kind: "blocked", reason: setupError(error) })
      ));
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
    const account = executionWallet(wallet);
    if (account) {
      url.searchParams.set("executionAccount", account.account);
      if (swap.mode === "targetOut") url.searchParams.set("walletOwner", swap.swapperAccount);
    }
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
    if (!response.ok) throw new Error(`Flashprofits request failed with status ${response.status}`);
    const result = responseSchema.safeParse(await response.json());
    if (!result.success) throw new Error("Flashprofits returned an invalid quote response");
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
    return await Promise.all(
      strategies.map((strategy) =>
        price(
          providers[strategy],
          result.data[strategy] ?? { status: "unavailable", reason: "No route" },
          swap,
          client,
          wallet,
          estimateSetup
        )
      )
    );
  } catch (failure) {
    const error = failure instanceof Error ? failure : new Error(String(failure));
    const failed = onlyProvider ? [onlyProvider] : [providers.electric, providers.direct];
    return failed.map((provider) => ({ success: false, provider, error }));
  }
}
