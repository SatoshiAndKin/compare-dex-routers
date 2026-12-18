import type { EIP1193Provider } from "./walletStore.svelte.js";
import type { Address } from "viem";
import { watchBalanceReader } from "../watch-balances.js";
import { exactAmount, canonicalToken } from "../native.js";
import { parseWalletChainId, readBalance } from "../wallet-rpc.js";

export interface TokenRef {
  address: string;
  decimals: number;
  symbol?: string;
}
export interface BalanceState {
  status: "idle" | "loading" | "ready" | "unavailable" | "wrong_network";
  raw: bigint | null;
  decimals: number | null;
}
function balanceState(
  token: TokenRef | null,
  status: BalanceState["status"],
  raw: bigint | null = null
): BalanceState {
  return { status: token ? status : "idle", raw, decimals: token?.decimals ?? null };
}

function resolvedBalance(token: TokenRef | null, raw: bigint | null): BalanceState {
  return balanceState(token, raw === null ? "unavailable" : "ready", raw);
}

let cacheEpoch = 0;
const cache = new Map<string, { raw: bigint; timestamp: number }>();
export function formatBalance(balance: bigint, decimals: number): string {
  const [whole = "0", fraction] = exactAmount(balance, decimals).split(".");
  const display = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${display}.${fraction.slice(0, 6)}` : display;
}

export async function fetchTokenBalance(
  provider: EIP1193Provider,
  tokenAddress: string,
  walletAddress: string,
  decimals: number,
  chainId: number
): Promise<bigint | null> {
  if (!provider || !walletAddress || !tokenAddress) return null;
  try {
    exactAmount(0n, decimals);
    const key = `${chainId}:${canonicalToken(tokenAddress).toLowerCase()}:${walletAddress.toLowerCase()}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.timestamp < 30_000) return cached.raw;
    const epoch = cacheEpoch;
    const raw = await readBalance(provider, walletAddress, tokenAddress);
    if (epoch === cacheEpoch) cache.set(key, { raw, timestamp: Date.now() });
    return raw;
  } catch {
    return null;
  }
}

class BalanceStore {
  private sequence = 0;
  private context: {
    provider: EIP1193Provider;
    account: string;
    chainId: number;
    token: string;
    outputToken: string | null;
  } | null = null;
  private updatedAt = 0;
  private pending: Promise<void> | undefined;

  inputBalance(
    provider: EIP1193Provider | null,
    account: string | null,
    chainId: number,
    token: string
  ): bigint | null {
    const context = this.context;
    return context &&
      context.provider === provider &&
      context.account === account?.toLowerCase() &&
      context.chainId === chainId &&
      context.token === canonicalToken(token).toLowerCase() &&
      this.from.status === "ready" &&
      Date.now() - this.updatedAt < 30_000
      ? this.from.raw
      : null;
  }

  refresh(
    provider: EIP1193Provider,
    account: string,
    chainId: number,
    fromToken: TokenRef,
    toToken: TokenRef | null,
    force = false
  ): Promise<void> | undefined {
    if (force) this.clearCache();
    if (!force && this.inputBalance(provider, account, chainId, fromToken.address) !== null) return;
    if (
      !force &&
      this.from.status === "loading" &&
      this.context?.provider === provider &&
      this.context.account === account.toLowerCase() &&
      this.context.chainId === chainId &&
      this.context.token === canonicalToken(fromToken.address).toLowerCase()
    )
      return this.pending;
    return this.fetchBalances(provider, account, chainId, fromToken, toToken);
  }
  from = $state<BalanceState>({ status: "idle", raw: null, decimals: null });
  to = $state<BalanceState>({ status: "idle", raw: null, decimals: null });
  get fromBalance(): string | null {
    return this.display(this.from);
  }
  get toBalance(): string | null {
    return this.display(this.to);
  }
  private display(balance: BalanceState): string | null {
    return balance.status === "ready" && balance.raw !== null && balance.decimals !== null
      ? formatBalance(balance.raw, balance.decimals)
      : null;
  }

  fetchBalances(
    provider: EIP1193Provider,
    account: string,
    chainId: number,
    fromToken: TokenRef | null,
    toToken: TokenRef | null
  ): Promise<void> {
    this.pending = this.loadBalances(provider, account, chainId, fromToken, toToken);
    return this.pending;
  }

  private async loadBalances(
    provider: EIP1193Provider,
    account: string,
    chainId: number,
    fromToken: TokenRef | null,
    toToken: TokenRef | null
  ): Promise<void> {
    const sequence = ++this.sequence;
    const retain =
      this.context?.provider === provider &&
      this.context.account === account.toLowerCase() &&
      this.context.chainId === chainId &&
      this.context.token === canonicalToken(fromToken?.address ?? "").toLowerCase() &&
      this.context.outputToken ===
        (toToken ? canonicalToken(toToken.address).toLowerCase() : null) &&
      this.from.status === "ready";
    this.context = fromToken
      ? {
          provider,
          account: account.toLowerCase(),
          chainId,
          token: canonicalToken(fromToken.address).toLowerCase(),
          outputToken: toToken ? canonicalToken(toToken.address).toLowerCase() : null,
        }
      : null;
    if (!retain) this.updatedAt = 0;
    if (!retain) {
      this.from = balanceState(fromToken, "loading");
      this.to = balanceState(toToken, "loading");
    }
    try {
      const actualChain = parseWalletChainId(await provider.request({ method: "eth_chainId" }));
      if (actualChain === null) throw new Error("Invalid wallet chain");
      if (sequence !== this.sequence) return;
      if (actualChain !== chainId) {
        this.from = { ...this.from, status: "wrong_network" };
        this.to = { ...this.to, status: "wrong_network" };
        return;
      }
      const [from, to] = await Promise.all([
        fromToken
          ? fetchTokenBalance(provider, fromToken.address, account, fromToken.decimals, chainId)
          : null,
        toToken
          ? fetchTokenBalance(provider, toToken.address, account, toToken.decimals, chainId)
          : null,
      ]);
      const checkedChain = parseWalletChainId(await provider.request({ method: "eth_chainId" }));
      if (checkedChain === null) throw new Error("Invalid wallet chain");
      if (sequence !== this.sequence) return;
      if (checkedChain !== chainId) {
        this.clearCache();
        this.from = { ...this.from, status: "wrong_network", raw: null };
        this.to = { ...this.to, status: "wrong_network", raw: null };
        return;
      }
      this.updatedAt = Date.now();
      this.from = resolvedBalance(fromToken, from);
      this.to = resolvedBalance(toToken, to);
    } catch {
      if (sequence !== this.sequence) return;
      this.from = { ...this.from, status: "unavailable", raw: null };
      this.to = { ...this.to, status: "unavailable", raw: null };
    }
  }
  async fetchWatchedBalances(
    account: Address,
    chainId: number,
    fromToken: TokenRef | null,
    toToken: TokenRef | null,
    signal: AbortSignal
  ): Promise<void> {
    this.clear();
    this.from = balanceState(fromToken, "loading");
    this.to = balanceState(toToken, "loading");
    const sequence = this.sequence;
    const read = watchBalanceReader(chainId, account, signal);
    const [from, to] = await Promise.all([
      read && fromToken ? read(fromToken.address).catch(() => null) : null,
      read && toToken ? read(toToken.address).catch(() => null) : null,
    ]);
    if (signal.aborted || sequence !== this.sequence) return;
    this.from = resolvedBalance(fromToken, from);
    this.to = resolvedBalance(toToken, to);
  }
  clear(): void {
    this.sequence++;
    this.context = null;
    this.pending = undefined;
    this.updatedAt = 0;
    this.from = { status: "idle", raw: null, decimals: null };
    this.to = { status: "idle", raw: null, decimals: null };
  }
  clearCache(): void {
    cacheEpoch++;
    cache.clear();
  }
}
export const balanceStore = new BalanceStore();
