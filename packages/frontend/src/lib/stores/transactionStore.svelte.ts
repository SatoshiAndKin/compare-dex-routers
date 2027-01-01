import {
  decodeFunctionResult,
  encodeFunctionData,
  keccak256,
  maxUint160,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import {
  readBalance,
  quantity,
  walletCode,
  gasMargin,
  transactionFees,
  hex,
  parseWalletChainId,
  type WalletTransaction,
} from "../wallet-rpc.js";
import { NATIVE_TOKEN, isNativeToken } from "../native.js";
import { balanceStore } from "./balanceStore.svelte.js";
import { comparisonStore, type Quote } from "./comparisonStore.svelte.js";
import { walletStore, type EIP1193Provider } from "./walletStore.svelte.js";
import { formStore } from "./formStore.svelte.js";
import {
  conversionInputToken,
  conversionTransaction,
  estimateConversionGas,
} from "../native-conversion.js";
import { tokenListStore } from "./tokenListStore.svelte.js";
import type { TransactionReference } from "../explorers.js";

export type TxStatus = "idle" | "pending" | "confirmed" | "failed";
export interface SwapConfirmationData {
  routerName: string;
  quote: Quote;
  originalAmountRaw?: string;
  refreshing?: boolean;
}
interface Allowance {
  amount: bigint | null;
  status: TxStatus;
}
interface WalletCheck {
  status: "checking" | "ready" | "approval" | "blocked";
  message: string;
  approvedAlternative?: boolean;
}
const MAX_UINT256 = "f".repeat(64);

type WalletSetup = NonNullable<Quote["wallet_setup"]>;
const executorAbi = parseAbi([
  "function owner() view returns (address)",
  "function interpreter() view returns (address)",
]);

const permit2Address = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const v4DirectRouter = "0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca";
const permit2Abi = parseAbi([
  "function approve(address token,address spender,uint160 amount,uint48 expiration)",
  "function allowance(address owner,address token,address spender) view returns (uint160 amount,uint48 expiration,uint48 nonce)",
]);
const permit2TokenAbi = parseAbi([
  "function approve(address spender,uint256 amount)",
  "function allowance(address owner,address spender) view returns (uint256)",
]);

async function permit2SetupIsReady(
  provider: EIP1193Provider,
  setup: WalletSetup,
  contract: Extract<WalletSetup["contract"], { kind: "permit2" }>,
  quote: Quote
): Promise<boolean> {
  const token = contract.token as Address;
  const amount = BigInt(contract.amount);
  if (
    quote.chainId !== 1 ||
    quote.from.toLowerCase() !== token.toLowerCase() ||
    contract.spender.toLowerCase() !== v4DirectRouter ||
    amount !== maximumSpend(quote) ||
    amount <= 0n ||
    amount > maxUint160 ||
    contract.deadline > 2 ** 48 - 1
  )
    throw new Error("Invalid Flashprofits Permit2 permission.");

  const router = contract.step === "router";
  const reset = contract.step === "reset";
  const expected = router
    ? encodeFunctionData({
        abi: permit2Abi,
        functionName: "approve",
        args: [token, v4DirectRouter, amount, contract.deadline],
      })
    : encodeFunctionData({
        abi: permit2TokenAbi,
        functionName: "approve",
        args: [permit2Address, reset ? 0n : amount],
      });
  if (
    setup.to.toLowerCase() !== (router ? permit2Address : token.toLowerCase()) ||
    setup.data.toLowerCase() !== expected
  )
    throw new Error("Unexpected Flashprofits Permit2 transaction.");

  const owner = sender(quote) as Address;
  const data = router
    ? encodeFunctionData({
        abi: permit2Abi,
        functionName: "allowance",
        args: [owner, token, v4DirectRouter],
      })
    : encodeFunctionData({
        abi: permit2TokenAbi,
        functionName: "allowance",
        args: [owner, permit2Address],
      });
  const result = await provider.request({
    method: "eth_call",
    params: [{ to: router ? permit2Address : token, data }, "latest"],
  });
  if (parseWalletChainId(await provider.request({ method: "eth_chainId" })) !== quote.chainId)
    throw new Error("Wallet network changed. Switch back to Ethereum to check permission.");
  if (router) {
    const [approved, expiration] = decodeFunctionResult({
      abi: permit2Abi,
      functionName: "allowance",
      data: result as Hex,
    });
    return approved >= amount && expiration >= contract.deadline;
  }
  const approved = decodeFunctionResult({
    abi: permit2TokenAbi,
    functionName: "allowance",
    data: result as Hex,
  });
  return reset ? approved === 0n : approved >= amount;
}

async function setupIsReady(
  provider: EIP1193Provider,
  setup: WalletSetup,
  quote: Quote
): Promise<boolean> {
  const { contract } = setup;
  if (contract.kind === "permit2") return permit2SetupIsReady(provider, setup, contract, quote);
  const code = await walletCode(provider, contract.address, quote.chainId);
  if (code === "0x") return false;
  if (contract.kind === "shared") {
    if (keccak256(code) !== contract.code_hash.toLowerCase())
      throw new Error(`Unexpected code at the Flashprofits ${contract.label} address.`);
    return true;
  }
  const read = async (functionName: "owner" | "interpreter"): Promise<Address> => {
    const data = await provider.request({
      method: "eth_call",
      params: [
        {
          to: contract.address,
          data: encodeFunctionData({ abi: executorAbi, functionName }),
        },
        "latest",
      ],
    });
    return decodeFunctionResult({ abi: executorAbi, functionName, data: data as Hex });
  };
  const [owner, interpreter] = await Promise.all([read("owner"), read("interpreter")]);
  if (
    owner.toLowerCase() !== sender(quote).toLowerCase() ||
    interpreter.toLowerCase() !== contract.interpreter.toLowerCase()
  )
    throw new Error("The Flashprofits wallet executor could not be verified.");
  return true;
}

function rejected(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as {
    code?: number;
    data?: unknown;
    error?: unknown;
    originalError?: unknown;
  };
  return (
    value.code === 4001 ||
    rejected(value.data) ||
    rejected(value.error) ||
    rejected(value.originalError)
  );
}
function allowanceKey(quote: Quote): string | null {
  const approval = quote.execution?.approval;
  return approval && quote.sender
    ? [quote.chainId, quote.sender, approval.token, approval.spender].join(":").toLowerCase()
    : null;
}
function sender(quote: Quote): string {
  if (!quote.sender) throw new Error("Quote has no connected account. Refresh quotes.");
  return quote.sender;
}
function maximumSpend(quote: Quote): bigint {
  return BigInt(quote.max_input_amount_raw ?? quote.input_amount_raw);
}

function quoteKey(quote: Quote): string {
  return JSON.stringify([
    quote.provider,
    quote.slippage_bps,
    quote.mode,
    quote.output_amount_raw,
    quote.chainId,
    quote.sender,
    quote.from,
    quote.to,
    quote.input_amount_raw,
    quote.max_input_amount_raw,
    quote.execution,
  ]);
}

class TransactionStore {
  allowances = $state<Record<string, Allowance>>({});
  swapStatus = $state<Record<string, TxStatus>>({});
  private swapTransactions = $state<Record<string, TransactionReference>>({});
  swapConfirmation = $state<SwapConfirmationData | null>(null);
  busy = $state(false);
  tradeProgress = $state<{ action: "approve" | "swap"; message: string } | null>(null);
  checks = $state<Record<string, WalletCheck>>({});
  private epoch = 0;
  private checksSequence = new Map<string, number>();
  private confirmationResolve: ((confirmed: boolean) => void) | null = null;
  private allowanceRequests = new Map<string, number>();
  private quoteAllowanceReads = new WeakMap<Quote, Promise<bigint | null>>();

  matches(quote: Quote): boolean {
    return Boolean(
      quote.simulation_status === "succeeded" &&
      quote.execution &&
      this.activeWallet(quote) &&
      comparisonStore.isCurrent(quote)
    );
  }

  canStartTrade(quote: Quote): boolean {
    return (
      this.matches(quote) ||
      Boolean(
        quote.simulation_status === "succeeded" &&
        quote.execution &&
        this.activeWallet(quote) &&
        comparisonStore.quotes.includes(quote) &&
        comparisonStore.hasMatchingRefresh(quote)
      )
    );
  }

  canSetUp(quote: Quote): boolean {
    return Boolean(
      quote.wallet_setup && comparisonStore.isCurrent(quote) && this.activeWallet(quote)
    );
  }

  private activeWallet(quote: Quote): boolean {
    return (
      !comparisonStore.routeChoiceRequired &&
      quote.provider === comparisonStore.activeProvider &&
      this.walletMatchesTrade(quote)
    );
  }

  private walletMatchesTrade(quote: Quote): boolean {
    return Boolean(
      quote.sender &&
      walletStore.provider &&
      walletStore.chainId === quote.chainId &&
      formStore.chainId === quote.chainId &&
      walletStore.address?.toLowerCase() === quote.sender.toLowerCase() &&
      formStore.fromToken?.address.toLowerCase() === quote.from.toLowerCase() &&
      formStore.toToken?.address.toLowerCase() === quote.to.toLowerCase() &&
      formStore.mode === quote.mode &&
      formStore.slippageBps === quote.slippage_bps &&
      (quote.mode === "exactIn" ? formStore.sellAmount : formStore.receiveAmount) === quote.amount
    );
  }

  private async assertContext(
    quote: Quote,
    provider: EIP1193Provider,
    setup = false
  ): Promise<void> {
    const matches = () => (setup ? this.canSetUp(quote) : this.matches(quote));
    if (!matches() || walletStore.provider !== provider)
      throw new Error("Wallet or quote changed. Refresh quotes.");
    const [chain, accounts] = await Promise.all([
      provider.request({ method: "eth_chainId" }),
      provider.request({ method: "eth_accounts" }),
    ]);
    if (
      !matches() ||
      walletStore.provider !== provider ||
      parseWalletChainId(chain) !== quote.chainId ||
      !Array.isArray(accounts) ||
      typeof accounts[0] !== "string" ||
      accounts[0].toLowerCase() !== quote.sender?.toLowerCase()
    ) {
      throw new Error("Wallet or quote changed. Refresh quotes.");
    }
  }

  getApproveStatus(quote: Quote): TxStatus {
    if (!this.canStartTrade(quote)) return "idle";
    const key = allowanceKey(quote);
    if (!key) return "confirmed";
    const entry = this.allowances[key];
    if (!entry) return "idle";
    if (entry.status === "pending") return "pending";
    return entry.amount !== null && entry.amount >= maximumSpend(quote)
      ? "confirmed"
      : entry.status;
  }

  getSwapStatus(quote: Quote): TxStatus {
    return this.swapStatus[quoteKey(quote)] ?? "idle";
  }

  getSwapTransaction(quote: Quote): TransactionReference | null {
    return this.swapTransactions[quoteKey(quote)] ?? null;
  }

  private async readAllowance(quote: Quote, provider: EIP1193Provider): Promise<bigint> {
    const approval = quote.execution?.approval;
    if (!approval || !quote.sender) throw new Error("No approval data for this quote");
    const data = `0xdd62ed3e${quote.sender.slice(2).toLowerCase().padStart(64, "0")}${approval.spender.slice(2).toLowerCase().padStart(64, "0")}`;
    const amount = await provider.request({
      method: "eth_call",
      params: [{ to: approval.token, data }, "latest"],
    });
    if (typeof amount !== "string" || !/^0x[0-9a-f]+$/i.test(amount))
      throw new Error("Cannot read token allowance");
    return BigInt(amount);
  }

  private isWalletRoute(quote: Quote, provider: EIP1193Provider): boolean {
    return Boolean(
      quote.execution &&
      !quote.wallet_setup &&
      quote.simulation_status === "succeeded" &&
      walletStore.provider === provider &&
      this.walletMatchesTrade(quote)
    );
  }

  private routeAllowance(
    quote: Quote,
    provider: EIP1193Provider,
    key: string,
    reads: Map<string, Promise<bigint | null>>
  ): Promise<bigint | null> {
    let read = reads.get(key);
    if (!read) {
      read = this.readAllowance(quote, provider).catch(() => null);
      reads.set(key, read);
    }
    return read;
  }

  refreshRouteAllowances(quotes: Quote[]): void {
    const provider = walletStore.provider;
    if (!provider) return;
    const reads = new Map<string, Promise<bigint | null>>();
    for (const quote of quotes) {
      const key = allowanceKey(quote);
      if (key && this.isWalletRoute(quote, provider) && !this.quoteAllowanceReads.has(quote))
        this.quoteAllowanceReads.set(quote, this.routeAllowance(quote, provider, key, reads));
    }
  }

  private async hasSwapApproval(
    quote: Quote,
    provider: EIP1193Provider,
    reads: Map<string, Promise<bigint | null>>,
    refreshed = false
  ): Promise<boolean> {
    if (!this.isWalletRoute(quote, provider)) return false;
    const key = allowanceKey(quote);
    if (!key) return true;
    const read =
      (!refreshed && this.quoteAllowanceReads.get(quote)) ||
      this.routeAllowance(quote, provider, key, reads);
    const amount = await read;
    return amount !== null && amount >= maximumSpend(quote);
  }

  async refreshAllowance(quote: Quote): Promise<void> {
    const key = allowanceKey(quote);
    const provider = walletStore.provider;
    if (!key || !provider || !this.matches(quote) || this.busy) return;
    const sequence = (this.allowanceRequests.get(key) ?? 0) + 1;
    this.allowanceRequests.set(key, sequence);
    this.allowances[key] = { amount: null, status: "idle" };
    try {
      await this.assertContext(quote, provider);
      const amount = await this.readAllowance(quote, provider);
      await this.assertContext(quote, provider);
      if (this.allowanceRequests.get(key) === sequence)
        this.allowances[key] = { amount, status: "idle" };
    } catch {
      if (this.allowanceRequests.get(key) === sequence)
        this.allowances[key] = { amount: null, status: "failed" };
    }
  }

  invalidate(): void {
    this.epoch++;
    this.quoteAllowanceReads = new WeakMap();
    this.finishConfirmation(false);
    comparisonStore.releaseWorkflow(true);
    this.checks = {};
    this.checksSequence.clear();
  }

  confirmSwap(): void {
    if (this.swapConfirmation?.refreshing) return;
    this.finishConfirmation(true);
  }

  cancelSwap(): void {
    const reviewing = this.swapConfirmation !== null;
    if (this.swapConfirmation?.refreshing) comparisonStore.cancelProviderRefresh();
    this.finishConfirmation(false);
    if (!reviewing || !comparisonStore.comparingApprovedTrades) comparisonStore.releaseWorkflow();
  }
  private finishConfirmation(confirmed: boolean): void {
    const resolve = this.confirmationResolve;
    this.confirmationResolve = null;
    this.swapConfirmation = null;
    resolve?.(confirmed);
  }

  private async receipt(
    provider: EIP1193Provider,
    hash: string,
    checkContext?: () => Promise<void>
  ): Promise<void> {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (checkContext) await checkContext();
      const receipt = (await provider.request({
        method: "eth_getTransactionReceipt",
        params: [hash],
      })) as { status?: string } | null;
      if (receipt) {
        if (receipt.status !== "0x1" && receipt.status !== "1")
          throw new Error("Transaction failed on chain");
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 1500));
    }
    throw new Error(`Confirmation is still pending for ${hash}`);
  }

  private start(keepRefresh = false): boolean {
    if (this.busy) return false;
    this.busy = true;
    if (!keepRefresh && comparisonStore.isLoading) comparisonStore.cancel();
    return true;
  }
  private startTrade(action: "approve" | "swap", quote: Quote) {
    if (this.busy) return null;
    if (!this.canStartTrade(quote)) {
      walletStore.setMessage("Wallet or quote changed. Refresh quotes.", true);
      return null;
    }
    const pendingRefresh = comparisonStore.pendingWalletRefresh(quote);
    if (!this.start(comparisonStore.isLoading)) return null;
    this.tradeProgress = {
      action,
      message:
        action === "approve" ? "Refreshing quote for approval…" : "Refreshing approved routes…",
    };
    return { pendingRefresh, progress: this.tradeProgress };
  }

  private finish(): void {
    this.tradeProgress = null;
    this.busy = false;
  }
  private requestConnection(): void {
    walletStore.requestMenu();
    walletStore.setMessage("Connect your wallet, then review a fresh quote.");
  }

  private transaction(quote: Quote): WalletTransaction {
    if (!quote.execution || !quote.sender)
      throw new Error("Refresh the quote for your connected wallet.");
    return {
      from: quote.sender,
      chainId: hex(quote.chainId),
      to: quote.execution.to,
      data: quote.execution.data,
      value: hex(quote.execution.value),
      ...(quote.execution.access_list && {
        type: "0x1" as const,
        accessList: quote.execution.access_list.entries,
      }),
    };
  }

  private async requireTokenBalance(quote: Quote, provider: EIP1193Provider): Promise<void> {
    if ((await readBalance(provider, sender(quote), quote.from)) < maximumSpend(quote))
      throw new Error(`Insufficient ${quote.from_symbol || "sell-token"} balance.`);
  }

  private async refreshQuote(
    quote: Quote,
    provider: EIP1193Provider,
    pendingRefresh: Promise<void> | null = null
  ): Promise<Quote> {
    if (!this.canStartTrade(quote) || walletStore.provider !== provider)
      throw new Error("Wallet or quote changed. Refresh quotes.");
    const epoch = this.epoch;
    comparisonStore.workflowProvider = quote.provider;
    let fresh = quote;
    if (pendingRefresh) {
      await pendingRefresh;
      const updated = comparisonStore.quotes.find(
        (candidate) => candidate.provider === quote.provider
      );
      if (!updated || comparisonStore.error)
        throw new Error(
          `${quote.provider} is unavailable after refreshing. Select and review another route.`
        );
      if (allowanceKey(updated) !== allowanceKey(quote))
        throw new Error("Approval contract changed. Review the refreshed quote.");
      fresh = updated;
    }
    if (epoch !== this.epoch) throw new Error("Wallet or trade changed. Review a fresh quote.");
    await this.assertContext(fresh, provider);
    return fresh;
  }

  getCheck(quote: Quote): WalletCheck {
    return (
      this.checks[quoteKey(quote)] ?? {
        status: "checking",
        message: "Checking wallet balances, allowance, and gas…",
      }
    );
  }

  async refreshChecks(quote: Quote): Promise<void> {
    const provider = walletStore.provider;
    if (!provider || !quote.execution || !quote.sender || this.busy) return;
    const key = quoteKey(quote);
    const sequence = (this.checksSequence.get(key) ?? 0) + 1;
    const epoch = this.epoch;
    this.checksSequence.set(key, sequence);
    const isLatest = () => epoch === this.epoch && this.checksSequence.get(key) === sequence;
    const apply = (value: WalletCheck) => {
      if (isLatest()) this.checks[key] = value;
    };
    apply({ status: "checking", message: "Checking wallet balances, allowance, and gas…" });
    try {
      if (walletStore.chainId !== quote.chainId)
        throw new Error("Wrong network. Switch your wallet network.");
      await this.assertContext(quote, provider);
      const simulated = BigInt(quote.gas_used ?? "0");
      if (simulated <= 0n)
        throw new Error("Gas check unavailable. Refresh quotes before continuing.");
      const allowanceId = allowanceKey(quote);
      const allowanceRead =
        allowanceId && !isNativeToken(quote.from)
          ? (this.quoteAllowanceReads.get(quote) ?? this.readAllowance(quote, provider))
          : null;
      const [allowance, fees, native] = await Promise.all([
        allowanceRead,
        transactionFees(
          provider,
          this.transaction(quote),
          quote.execution.access_list
            ? BigInt(quote.execution.access_list.gas_limit)
            : gasMargin(simulated)
        ),
        readBalance(provider, quote.sender, NATIVE_TOKEN),
        this.requireTokenBalance(quote, provider),
      ]);
      if (native < BigInt(quote.execution.value) + fees.reserve)
        throw new Error("Insufficient gas balance for this swap.");
      await this.assertContext(quote, provider);
      if (allowanceRead && allowance === null) throw new Error("Cannot read token allowance");
      const approval = allowance !== null && allowance < maximumSpend(quote);
      if (allowanceId && !this.busy && isLatest())
        this.allowances[allowanceId] = { amount: allowance, status: "idle" };
      const approvedAlternative =
        approval && (await this.hasApprovedAlternative(quote, provider, allowanceId, allowance));
      apply({
        status: approval ? "approval" : "ready",
        approvedAlternative,
        message: approvedAlternative
          ? "Swap can use an approved route."
          : approval
            ? "Approval required before swapping."
            : "",
      });
    } catch (error) {
      apply({
        status: "blocked",
        message:
          error instanceof Error ? error.message : "Wallet checks unavailable. Refresh to retry.",
      });
    }
  }

  private async hasApprovedAlternative(
    quote: Quote,
    provider: EIP1193Provider,
    key: string | null,
    allowance: bigint | null
  ): Promise<boolean> {
    const reads = new Map<string, Promise<bigint | null>>();
    if (key) reads.set(key, Promise.resolve(allowance));
    const alternatives = comparisonStore.quotes.filter(
      (candidate) => candidate !== quote && comparisonStore.isCurrent(candidate)
    );
    const approved = await Promise.all(
      alternatives.map((candidate) => this.hasSwapApproval(candidate, provider, reads))
    );
    return this.matches(quote) && approved.some(Boolean);
  }

  private compareAfterApproval(quote: Quote, provider: EIP1193Provider): Promise<void> {
    return comparisonStore.compareAfterApproval(quote, async (candidates) => {
      const reads = new Map<string, Promise<bigint | null>>();
      return Promise.all(
        candidates.map(async (candidate) => {
          if (!this.isWalletRoute(candidate, provider)) return "unavailable";
          const key = allowanceKey(candidate);
          if (!key) return "approved";
          const amount = await this.routeAllowance(candidate, provider, key, reads);
          if (amount === null) return "unavailable";
          return amount >= maximumSpend(candidate) ? "approved" : "approval";
        })
      );
    });
  }

  async approve(_routerName: string, quote: Quote): Promise<void> {
    const provider = walletStore.provider;
    if (!walletStore.isConnected || !provider) {
      this.requestConnection();
      return;
    }
    const trade = this.startTrade("approve", quote);
    if (!trade) return;
    let key = allowanceKey(quote);
    try {
      quote = await this.refreshQuote(quote, provider, trade.pendingRefresh);
      key = allowanceKey(quote);
      trade.progress.message = "Checking allowance, balance, and gas…";
      const approval = quote.execution?.approval;
      if (!key || !approval) return;
      // Supersede a display-only allowance read that may still be in flight.
      this.allowanceRequests.set(key, (this.allowanceRequests.get(key) ?? 0) + 1);
      const amount = await this.readAllowance(quote, provider);
      if (amount >= maximumSpend(quote)) {
        await this.assertContext(quote, provider);
        this.allowances[key] = { amount, status: "idle" };
        await this.compareAfterApproval(quote, provider);
        return;
      }
      const cap = quote.execution?.wallet_simulation
        ? maximumSpend(quote).toString(16).padStart(64, "0")
        : MAX_UINT256;
      const amounts =
        quote.execution?.approval_reset && amount > 0n ? ["0".repeat(64), cap] : [cap];
      this.quoteAllowanceReads = new WeakMap();
      for (const approved of amounts) {
        const tx: WalletTransaction = {
          from: sender(quote),
          chainId: hex(quote.chainId),
          to: approval.token,
          value: "0x0",
          data: `0x095ea7b3${approval.spender.slice(2).toLowerCase().padStart(64, "0")}${approved}`,
        };
        const [estimate] = await Promise.all([
          provider.request({ method: "eth_estimateGas", params: [tx] }),
          this.requireTokenBalance(quote, provider),
        ]);
        const gas = gasMargin(quantity(estimate, "Approval gas estimate"));
        const [fees, native] = await Promise.all([
          transactionFees(provider, tx, gas, true),
          readBalance(provider, sender(quote), NATIVE_TOKEN),
        ]);
        if (native < fees.reserve) throw new Error("Insufficient gas balance for approval.");
        await this.assertContext(quote, provider);
        trade.progress.message =
          approved === "0".repeat(64)
            ? "Confirm the allowance reset in your wallet."
            : "Confirm approval in your wallet.";
        this.allowances[key] = { amount: null, status: "pending" };
        const hash = await provider.request({
          method: "eth_sendTransaction",
          params: [{ ...tx, gas: hex(gas), gasPrice: hex(fees.gasPrice) }],
        });
        if (typeof hash !== "string") throw new Error("Wallet returned no transaction hash");
        const transaction = { chainId: quote.chainId, hash };
        trade.progress.message = "Waiting for approval confirmation…";
        walletStore.setMessage("Approval submitted", false, transaction);
        await this.receipt(provider, hash, () => this.assertContext(quote, provider));
        const confirmedAmount = await this.readAllowance(quote, provider);
        await this.assertContext(quote, provider);
        this.allowances[key] = { amount: confirmedAmount, status: "idle" };
        walletStore.setMessage("Approval confirmed", false, transaction);
      }
      trade.progress.message = "Approval confirmed. Comparing trades with existing allowances…";
      await this.compareAfterApproval(quote, provider);
      balanceStore.clearCache();
    } catch (error) {
      if (rejected(error)) comparisonStore.releaseWorkflow();
      if (key) this.allowances[key] = { amount: null, status: rejected(error) ? "idle" : "failed" };
      walletStore.setMessage(
        rejected(error)
          ? "Transaction canceled"
          : error instanceof Error
            ? error.message
            : "Approval failed",
        true
      );
    } finally {
      this.finish();
    }
  }

  private async sendSetup(quote: Quote, setup: WalletSetup, provider: EIP1193Provider) {
    if (await setupIsReady(provider, setup, quote)) return;
    if (setup.contract.kind === "shared") {
      const deployerCode = await walletCode(provider, setup.to, quote.chainId);
      if (keccak256(deployerCode) !== setup.contract.deployer_code_hash.toLowerCase())
        throw new Error("The Flashprofits contract deployer could not be verified.");
    }
    const tx = {
      to: setup.to,
      data: setup.data,
      from: sender(quote),
      chainId: hex(quote.chainId),
      value: "0x0",
    };
    const gas = gasMargin(
      quantity(
        await provider.request({ method: "eth_estimateGas", params: [tx] }),
        "Setup gas estimate"
      )
    );
    if (await setupIsReady(provider, setup, quote)) return;
    await this.assertContext(quote, provider, true);
    const hash = await provider.request({
      method: "eth_sendTransaction",
      params: [{ ...tx, gas: hex(gas) }],
    });
    if (typeof hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(hash))
      throw new Error("Wallet returned no transaction hash.");
    return hash;
  }

  async setUpWallet(quote: Quote): Promise<void> {
    const provider = walletStore.provider;
    const setup = quote.wallet_setup;
    if (!provider || !setup || !this.canSetUp(quote) || !this.start()) return;
    comparisonStore.workflowProvider = quote.provider;
    const { contract } = setup;
    const label =
      contract.kind === "shared"
        ? contract.label
        : contract.kind === "permit2"
          ? "Permit2 permission"
          : "wallet executor";
    const epoch = this.epoch;
    let reference: TransactionReference | undefined;
    try {
      await this.assertContext(quote, provider, true);
      try {
        const hash = await this.sendSetup(quote, setup, provider);
        if (hash) {
          reference = { chainId: quote.chainId, hash };
          walletStore.setMessage(`Flashprofits ${label} transaction submitted.`, false, reference);
          await this.receipt(provider, hash);
        }
      } catch (error) {
        // Another wallet may have deployed the shared contract before this transaction landed.
        if (rejected(error) || !(await setupIsReady(provider, setup, quote).catch(() => false)))
          throw error;
      }
      if (!(await setupIsReady(provider, setup, quote)))
        throw new Error(`The Flashprofits ${label} could not be verified after confirmation.`);
      if (epoch !== this.epoch || !this.activeWallet(quote) || walletStore.provider !== provider)
        return;
      walletStore.setMessage(`Flashprofits ${label} ready. Refreshing quotes…`, false, reference);
      await comparisonStore.refreshProvider(quote);
      if (epoch === this.epoch)
        walletStore.setMessage(
          comparisonStore.error
            ? `Flashprofits ${label} ready. Refresh quotes to continue.`
            : `Flashprofits ${label} ready.`,
          false,
          reference
        );
    } catch (error) {
      walletStore.setMessage(
        rejected(error)
          ? "Flashprofits setup canceled. Use the quote’s setup button to resume."
          : error instanceof Error
            ? error.message
            : "Flashprofits setup failed.",
        true,
        reference
      );
    } finally {
      this.finish();
    }
  }

  async convertNative(): Promise<void> {
    const conversion = formStore.nativeConversion;
    const amount = formStore.conversionAmount;
    const chainId = formStore.chainId;
    if (!conversion || amount === null || !formStore.canSubmit || this.busy) return;
    const { asset, unwrap } = conversion;
    const action = unwrap ? "Unwrap" : "Wrap";
    const { provider, address } = walletStore;
    if (!provider || !address) {
      walletStore.requestMenu();
      walletStore.setMessage(`Connect your wallet to ${action.toLowerCase()} ${asset.symbol}.`);
      return;
    }
    if (walletStore.chainId !== chainId) {
      await walletStore.switchChain(chainId);
      return;
    }
    if (!this.start()) return;

    const epoch = this.epoch;
    const checkNetwork = async () => {
      if (parseWalletChainId(await provider.request({ method: "eth_chainId" })) !== chainId)
        throw new Error("Wallet network changed. Check the transaction in your wallet.");
    };
    const checkContext = async () => {
      const [, accounts] = await Promise.all([
        checkNetwork(),
        provider.request({ method: "eth_accounts" }),
      ]);
      const current = formStore.nativeConversion;
      if (
        epoch !== this.epoch ||
        provider !== walletStore.provider ||
        walletStore.chainId !== chainId ||
        walletStore.address?.toLowerCase() !== address.toLowerCase() ||
        formStore.chainId !== chainId ||
        current?.unwrap !== unwrap ||
        current.asset.wrapped.toLowerCase() !== asset.wrapped.toLowerCase() ||
        formStore.conversionAmount !== amount ||
        !Array.isArray(accounts) ||
        typeof accounts[0] !== "string" ||
        accounts[0].toLowerCase() !== address.toLowerCase()
      )
        throw new Error("Wallet or conversion changed. Review the amount and try again.");
      if (tokenListStore.blocksToken(chainId, asset.wrapped))
        throw new Error("The wrapped token is blocked by your token safety settings.");
    };

    let reference: TransactionReference | undefined;
    try {
      await checkContext();
      if ((await readBalance(provider, address, conversionInputToken(conversion))) < amount)
        throw new Error("Insufficient balance for this conversion.");
      const tx = conversionTransaction(conversion, address, amount);
      const gas = await estimateConversionGas(provider, tx);
      const fees = await transactionFees(provider, tx, gas, true);
      if ((await readBalance(provider, address, NATIVE_TOKEN)) < BigInt(tx.value) + fees.reserve)
        throw new Error(`Insufficient ${asset.symbol} balance to pay network fees.`);
      await checkContext();
      const hash = await provider.request({
        method: "eth_sendTransaction",
        params: [{ ...tx, gas: hex(gas), gasPrice: hex(fees.gasPrice) }],
      });
      if (typeof hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(hash))
        throw new Error("Wallet returned no transaction hash.");
      reference = { chainId, hash };
      walletStore.setMessage(`${action} submitted`, false, reference);
      await this.receipt(provider, hash, checkNetwork);
      walletStore.setMessage(`${action} confirmed`, false, reference);
      balanceStore.clearCache();
    } catch (error) {
      const canceled = rejected(error);
      walletStore.setMessage(
        canceled
          ? `${action} canceled`
          : error instanceof Error
            ? error.message
            : `${action} failed`,
        !canceled,
        reference
      );
    } finally {
      this.finish();
    }
  }

  private async requireSwapAllowance(quote: Quote, provider: EIP1193Provider) {
    if (
      quote.execution?.approval &&
      (await this.readAllowance(quote, provider)) < maximumSpend(quote)
    )
      throw new Error("Token allowance changed. Refresh approved routes.");
  }

  async swap(routerName: string, quote: Quote): Promise<void> {
    const provider = walletStore.provider;
    if (!walletStore.isConnected || !provider) {
      this.requestConnection();
      return;
    }
    const trade = this.startTrade("swap", quote);
    if (!trade) return;
    const originalProvider = quote.provider;
    const originalAmountRaw =
      quote.mode === "exactOut" ? quote.input_amount_raw : quote.output_amount_raw;
    const confirmation = new Promise<boolean>((resolve) => {
      this.confirmationResolve = resolve;
      this.swapConfirmation = { routerName, quote, refreshing: true };
    });
    let preparing = true;
    let key = quoteKey(quote);
    try {
      comparisonStore.workflowProvider = quote.provider;
      const initialAllowances = new Map<string, Promise<bigint | null>>();
      const refreshedAllowances = new Map<string, Promise<bigint | null>>();
      quote = await comparisonStore.refreshApprovedRoutes(quote, (candidate, refreshed) =>
        this.hasSwapApproval(
          candidate,
          provider,
          refreshed ? refreshedAllowances : initialAllowances,
          refreshed
        )
      );
      if (!this.swapConfirmation) return;
      await this.assertContext(quote, provider);
      if (!this.swapConfirmation) return;
      key = quoteKey(quote);
      preparing = false;
      trade.progress.message = "Review the verified quote.";
      this.swapConfirmation = { routerName: quote.provider, quote, originalAmountRaw };
      if (!(await confirmation)) return;
      trade.progress.message = "Checking allowance, balance, and gas…";
      await this.assertContext(quote, provider);
      const execution = quote.execution;
      if (!execution) throw new Error("Quote has no execution data. Refresh quotes.");
      await Promise.all([
        this.requireSwapAllowance(quote, provider),
        this.requireTokenBalance(quote, provider),
      ]);
      const transaction = this.transaction(quote);
      const simulated = BigInt(quote.gas_used ?? "0");
      const walletSimulation = execution.wallet_simulation;
      if (simulated <= 0n)
        throw new Error("Gas check unavailable. Refresh quotes before continuing.");
      const verifiedGas = execution.access_list?.gas_limit ?? walletSimulation?.gas;
      const gas = verifiedGas ? BigInt(verifiedGas) : gasMargin(simulated);
      const [fees, native] = await Promise.all([
        transactionFees(provider, transaction, gas, true),
        readBalance(provider, sender(quote), NATIVE_TOKEN),
      ]);
      const gasPrice = walletSimulation ? BigInt(walletSimulation.gas_price) : fees.gasPrice;
      if (native < BigInt(execution.value) + (walletSimulation ? gas * gasPrice : fees.reserve))
        throw new Error("Insufficient gas balance for this swap.");
      // Fee and gas reads can take time. Recheck spendability and identity immediately before sending.
      await Promise.all([
        this.requireTokenBalance(quote, provider),
        this.requireSwapAllowance(quote, provider),
      ]);
      await this.assertContext(quote, provider);
      if (execution.deadline_timestamp !== undefined || execution.deadline_block !== undefined) {
        const head = await provider.request({
          method: "eth_getBlockByNumber",
          params: ["latest", false],
        });
        if (!head || typeof head !== "object")
          throw new Error("Could not verify the swap deadline.");
        const block = head as { timestamp?: unknown; number?: unknown };
        if (
          (execution.deadline_timestamp !== undefined &&
            quantity(block.timestamp, "Block timestamp") >= BigInt(execution.deadline_timestamp)) ||
          (execution.deadline_block !== undefined &&
            quantity(block.number, "Block number") >= BigInt(execution.deadline_block))
        )
          throw new Error("Swap deadline passed. Refresh quotes and review again.");
        await this.assertContext(quote, provider);
      }
      trade.progress.message = "Confirm swap in your wallet.";
      this.swapStatus[key] = "pending";
      this.quoteAllowanceReads = new WeakMap();
      const hash = await provider.request({
        method: "eth_sendTransaction",
        params: [{ ...transaction, gas: hex(gas), gasPrice: hex(gasPrice) }],
      });
      if (typeof hash !== "string") throw new Error("Wallet returned no transaction hash");
      const reference = { chainId: quote.chainId, hash };
      this.swapTransactions[key] = reference;
      trade.progress.message = "Waiting for swap confirmation…";
      walletStore.setMessage("Swap submitted", false, reference);
      await this.receipt(provider, hash, () => this.assertContext(quote, provider));
      this.swapStatus[key] = "confirmed";
      comparisonStore.releaseWorkflow(quote.provider !== originalProvider);
      walletStore.setMessage("Swap confirmed", false, reference);
      balanceStore.clearCache();
    } catch (error) {
      if (preparing && !this.swapConfirmation) return;
      this.quoteAllowanceReads = new WeakMap();
      if (rejected(error) && !comparisonStore.comparingApprovedTrades)
        comparisonStore.releaseWorkflow();
      this.swapStatus[key] = rejected(error) ? "idle" : "failed";
      walletStore.setMessage(
        rejected(error) ? "Swap canceled" : error instanceof Error ? error.message : "Swap failed",
        true
      );
    } finally {
      this.finishConfirmation(false);
      this.finish();
    }
  }
}
export const transactionStore = new TransactionStore();
