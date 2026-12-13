<script lang="ts">
  /**
   * CompareForm — container assembling all form components.
   * Calls the comparison API and updates the comparison store on submit.
   */
  import { formStore } from "../stores/formStore.svelte.js";
  import {
    comparisonStore,
    requestQuotes,
    type CompareParams,
  } from "../stores/comparisonStore.svelte.js";
  import { updateUrl } from "../stores/urlSync.svelte.js";
  import { preferencesStore } from "../stores/preferencesStore.svelte.js";
  import { autoRefreshStore, AUTO_REFRESH_SECONDS } from "../stores/autoRefreshStore.svelte.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import { balanceStore } from "../stores/balanceStore.svelte.js";
  import { onDestroy, untrack, tick, type Snippet } from "svelte";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import { canQuoteWallet } from "../quote-preview.js";
  import { exactAmount, isNativeToken } from "../native.js";
  import { conversionTransaction, estimateConversionGas } from "../native-conversion.js";
  import {
    gasMargin,
    transactionFees,
    hex,
    parseWalletChainId,
    readBalance,
  } from "../wallet-rpc.js";
  import ChainSelector from "./ChainSelector.svelte";
  import TokenInput from "./TokenInput.svelte";
  import AmountFields from "./AmountFields.svelte";
  import SlippagePresets from "./SlippagePresets.svelte";

  let { wallet }: { wallet?: Snippet } = $props();

  const AUTO_COMPARE_DELAY_MS = 600;
  const SELL_BALANCE_PERCENTAGES = [25, 50, 75] as const;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let wasBusy = false;
  const conversion = $derived(formStore.nativeConversion);
  const actionLabel = $derived.by(() => {
    if (!conversion) return comparisonStore.isLoading ? "Comparing…" : "Compare Quotes";
    const action = conversion.unwrap ? "Unwrap" : "Wrap";
    if (walletStore.isConnected && walletStore.chainId !== formStore.chainId)
      return "Switch network";
    return `${action} ${conversion.unwrap ? "W" : ""}${conversion.asset.symbol}`;
  });

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  function currentParams(): CompareParams | null {
    const chainId = formStore.chainId;
    const from = formStore.fromToken?.address;
    const to = formStore.toToken?.address;
    const amount = formStore.mode === "exactIn" ? formStore.sellAmount : formStore.receiveAmount;
    const sender = walletStore.address ?? undefined;
    const slippageBps = formStore.slippageBps;
    const mode = formStore.mode;
    if (formStore.nativeConversion || !formStore.canSubmit || !from || !to || !amount) return null;
    const maxHops = chainId === 1 ? preferencesStore.maxHops : undefined;
    return { chainId, from, to, amount, sender, slippageBps, mode, maxHops };
  }

  $effect(() => {
    const params = currentParams();
    const isConversion = Boolean(formStore.nativeConversion);
    const walletChain = walletStore.chainId;
    const provider = walletStore.provider;
    // Wallet state is part of the execution context even when the form chain stays fixed.
    void walletChain;
    void provider;
    untrack(() => {
      generation++;
      clearTimer();
      transactionStore.invalidate();
      comparisonStore.invalidate(!isConversion);
      comparisonStore.isLoading = params !== null;
      autoRefreshStore.stop();
      if (params)
        timer = setTimeout(() => {
          void runCompare(params, generation);
        }, AUTO_COMPARE_DELAY_MS);
    });
    return clearTimer;
  });

  $effect(() => {
    const busy = transactionStore.busy;
    if (wasBusy && !busy)
      untrack(() => {
        clearTimer();
        const params = currentParams();
        if (params) void runCompare(params, generation);
      });
    wasBusy = busy;
  });

  onDestroy(() => {
    generation++;
    clearTimer();
    comparisonStore.invalidate();
    autoRefreshStore.stop();
    transactionStore.invalidate();
  });

  function inputBalance(): bigint | null {
    if (walletStore.chainId !== formStore.chainId || !formStore.fromToken) return null;
    return balanceStore.inputBalance(
      walletStore.provider,
      walletStore.address,
      formStore.chainId,
      formStore.fromToken.address
    );
  }

  // A completed balance read can promote a preview without invalidating a route workflow.
  let lastEligibility = "";
  $effect(() => {
    const status = balanceStore.from.status;
    const raw = balanceStore.from.raw;
    void status;
    void raw;
    untrack(() => {
      const params = currentParams();
      if (!params || transactionStore.busy || status === "loading") return;
      const balance = inputBalance();
      const eligible =
        params.mode === "exactIn"
          ? canQuoteWallet(params, balance, formStore.fromToken!.decimals!)
          : balance !== null &&
            comparisonStore.quotes.some(
              (quote) =>
                quote.chainId === params.chainId &&
                quote.from.toLowerCase() === params.from.toLowerCase() &&
                quote.to.toLowerCase() === params.to.toLowerCase() &&
                quote.mode === params.mode &&
                quote.amount === params.amount &&
                BigInt(quote.input_amount_raw) <= balance
            );
      const key = `${params.sender}:${params.chainId}:${params.from}:${params.amount}:${params.mode}:${eligible}`;
      if (
        key === lastEligibility &&
        !(
          eligible &&
          !comparisonStore.isLoading &&
          comparisonStore.quotes.length > 0 &&
          comparisonStore.quotes.every((quote) => quote.sender === null)
        )
      )
        return;
      lastEligibility = key;
      if (comparisonStore.isLoading) return;
      comparisonStore.isStale = true;
      comparisonStore.isLoading = true;
      clearTimer();
      timer = setTimeout(() => void runCompare(params, generation), AUTO_COMPARE_DELAY_MS);
    });
  });

  async function runCompare(
    params: CompareParams,
    epoch: number,
    forceBalance = false
  ): Promise<void> {
    if (epoch !== generation || transactionStore.busy) return;
    autoRefreshStore.stop();
    updateUrl(params);
    preferencesStore.saveForChain(params.chainId);
    const token = formStore.fromToken;
    const output = formStore.toToken;
    if (
      walletStore.provider &&
      params.sender &&
      walletStore.chainId === params.chainId &&
      token?.decimals !== null &&
      token
    ) {
      const refreshed = balanceStore.refresh(
        walletStore.provider,
        params.sender,
        params.chainId,
        { address: token.address, decimals: token.decimals },
        output && output.decimals !== null
          ? { address: output.address, decimals: output.decimals }
          : null,
        forceBalance
      );
      if (forceBalance) {
        comparisonStore.isStale = true;
        comparisonStore.isLoading = true;
        await refreshed;
        if (epoch !== generation || transactionStore.busy) return;
      }
    }
    await comparisonStore.compare(params, { read: inputBalance, decimals: token?.decimals ?? 18 });
    if (epoch !== generation || transactionStore.busy) return;
    autoRefreshStore.start(AUTO_REFRESH_SECONDS, () => {
      const current = currentParams();
      if (current) void runCompare(current, epoch);
    });
    if (comparisonStore.quotes.length === 0) {
      autoRefreshStore.setErrorMessage("Quote request failed. The next refresh will retry.");
    }
  }

  let fillingBalance = $state(false);
  let balanceMessage = $state("");
  const wrongSellNetwork = $derived(
    walletStore.chainId !== formStore.chainId || balanceStore.from.status === "wrong_network"
  );
  const balanceActionBusy = $derived(fillingBalance || transactionStore.busy);

  async function useSellBalance(
    percent: (typeof SELL_BALANCE_PERCENTAGES)[number] | 100
  ): Promise<void> {
    if (balanceActionBusy) return;
    const token = formStore.fromToken;
    const account = walletStore.address;
    const provider = walletStore.provider;
    const chainId = formStore.chainId;
    if (wrongSellNetwork) {
      if (percent === 100) await walletStore.switchChain(chainId);
      return;
    }
    if (
      !token ||
      token.decimals === null ||
      !account ||
      !provider ||
      balanceStore.from.raw === null
    )
      return;
    const epoch = generation;
    const selectedConversion = conversion;
    const reserveGas = percent === 100 && isNativeToken(token.address);
    fillingBalance = true;
    balanceMessage = "";
    try {
      const checkWallet = async () => {
        const [chain, accounts] = await Promise.all([
          provider.request({ method: "eth_chainId" }),
          provider.request({ method: "eth_accounts" }),
        ]);
        if (
          parseWalletChainId(chain) !== chainId ||
          !Array.isArray(accounts) ||
          accounts[0]?.toLowerCase() !== account.toLowerCase()
        )
          throw new Error("Wallet account or network changed. Refresh balances.");
      };
      await checkWallet();
      let raw = await readBalance(provider, account, token.address);
      if (reserveGas) {
        if (raw <= 0n) throw new Error("No native balance is available after reserving gas.");
        let reserve: bigint;
        if (selectedConversion && !selectedConversion.unwrap) {
          const probe = conversionTransaction(selectedConversion, account, 1n);
          const gas = await estimateConversionGas(provider, probe);
          // Use the full balance for the fee estimate so L2 data fees include the value bytes.
          const tx = conversionTransaction(selectedConversion, account, raw);
          reserve = (await transactionFees(provider, tx, gas, true)).reserve;
        } else {
          if (!formStore.toToken)
            throw new Error("Select a receive token before estimating the gas reserve.");
          const params: CompareParams = {
            chainId,
            from: token.address,
            to: formStore.toToken.address,
            amount: exactAmount(raw, token.decimals),
            mode: "exactIn",
            slippageBps: formStore.slippageBps,
            maxHops: chainId === 1 ? preferencesStore.maxHops : undefined,
            sender: account,
          };
          const preview = await requestQuotes(params);
          const providerName = comparisonStore.activeProvider ?? preview.recommendation;
          const route = preview.quotes.find((quote) => quote.provider === providerName);
          if (!route?.execution || !route.gas_used || BigInt(route.gas_used) <= 0n)
            throw new Error(
              "A route gas estimate is unavailable. Enter a native amount manually and leave gas in your wallet."
            );
          reserve = (
            await transactionFees(
              provider,
              {
                from: account,
                chainId: hex(chainId),
                to: route.execution.to,
                data: route.execution.data,
                value: hex(route.execution.value),
              },
              gasMargin(BigInt(route.gas_used))
            )
          ).reserve;
        }
        raw = raw > reserve ? raw - reserve : 0n;
        if (raw === 0n) throw new Error("No native balance is available after reserving gas.");
      } else if (percent !== 100) {
        raw = (raw * BigInt(percent)) / 100n;
        if (raw === 0n) throw new Error("This percentage is less than one token unit.");
      }
      await checkWallet();
      if (
        epoch !== generation ||
        transactionStore.busy ||
        provider !== walletStore.provider ||
        account !== walletStore.address ||
        chainId !== walletStore.chainId
      )
        return;
      if (reserveGas)
        balanceMessage =
          "An estimated gas reserve was deducted. Fees will be checked again before submission.";
      formStore.mode = "exactIn";
      formStore.sellAmount = exactAmount(raw, token.decimals);
      await tick();
      clearTimer();
      const params = currentParams();
      if (params) await runCompare(params, generation);
    } catch (error) {
      if (epoch === generation)
        balanceMessage = `Cannot fill balance: ${error instanceof Error ? error.message : "Fee data unavailable. Enter an amount manually."}`;
    } finally {
      fillingBalance = false;
    }
  }
  function balanceLabel(side: "from" | "to"): string {
    if (walletStore.chainId !== formStore.chainId || balanceStore[side].status === "wrong_network")
      return "Switch network";
    const value = side === "from" ? balanceStore.fromBalance : balanceStore.toBalance;
    if (value !== null) return `Balance: ${value}`;
    return balanceStore[side].status === "loading" ? "Balance loading…" : "Balance unavailable";
  }

  async function handleSubmit(event: Event): Promise<void> {
    event.preventDefault();
    clearTimer();
    if (conversion) {
      const { chainId, fromToken, toToken, mode, sellAmount, receiveAmount } = formStore;
      updateUrl({
        chainId,
        from: fromToken?.address,
        to: toToken?.address,
        mode,
        amount: mode === "exactIn" ? sellAmount : receiveAmount,
      });
      preferencesStore.saveForChain(chainId);
      await transactionStore.convertNative();
      return;
    }
    const params = currentParams();
    if (params) await runCompare(params, generation, true);
  }
</script>

<form
  id="compare-form"
  class="compare-form"
  aria-label={conversion ? (conversion.unwrap ? "Unwrap" : "Wrap") : "Swap"}
  onsubmit={handleSubmit}
  novalidate
>
  {#snippet slippage()}<SlippagePresets />{/snippet}
  <AmountFields conversion={Boolean(conversion)} settings={conversion ? undefined : slippage}>
    {#snippet chain()}<ChainSelector />{/snippet}
    {#snippet sellToken()}<TokenInput type="from" />{/snippet}
    {#snippet buyToken()}<TokenInput type="to" />{/snippet}
    {#snippet reverse(reverseTrade)}
      <button
        type="button"
        class="swap-tokens"
        aria-label="Swap tokens"
        title="Swap tokens"
        disabled={!formStore.fromToken ||
          !formStore.toToken ||
          transactionStore.busy ||
          fillingBalance}
        onclick={() => {
          reverseTrade();
          balanceMessage = "";
        }}
      >
        <span aria-hidden="true">⇅</span>
      </button>
    {/snippet}
    {#snippet sellBalance()}
      {#if walletStore.isConnected}
        <div class="balance-actions">
          <button
            type="button"
            class="balance-display"
            aria-label="From token balance"
            title={wrongSellNetwork ? "Switch network" : "Use max spendable balance"}
            disabled={balanceActionBusy ||
              (!wrongSellNetwork && balanceStore.from.status !== "ready")}
            onclick={() => void useSellBalance(100)}
          >
            {balanceLabel("from")}
            {formStore.fromToken?.symbol ?? ""}
          </button>
          <div class="balance-shortcuts">
            {#each SELL_BALANCE_PERCENTAGES as percent (percent)}
              <button
                type="button"
                class="balance-display balance-percentage"
                aria-label="Use {percent}% of sell balance"
                disabled={balanceActionBusy ||
                  wrongSellNetwork ||
                  balanceStore.from.status !== "ready" ||
                  balanceStore.from.raw === 0n}
                onclick={() => void useSellBalance(percent)}
              >
                {percent}%
              </button>
            {/each}
          </div>
        </div>
      {/if}
    {/snippet}
    {#snippet buyBalance()}
      {#if walletStore.isConnected}
        <span class="balance-display" aria-label="To token balance">
          {`${balanceLabel("to")} ${formStore.toToken?.symbol ?? ""}`}
        </span>
      {/if}
    {/snippet}
  </AmountFields>
  {#if balanceMessage}<span class="balance-display" role="status">{balanceMessage}</span>{/if}

  {#if conversion}
    <span class="balance-display">Converts 1:1. Network fees apply.</span>
  {/if}
  <div class="swap-actions">
    <button
      class="submit-btn"
      type="submit"
      disabled={transactionStore.busy ||
        (conversion
          ? fillingBalance || !formStore.canSubmit || formStore.conversionAmount === null
          : !formStore.canSubmit || comparisonStore.isLoading)}
      aria-busy={conversion ? transactionStore.busy : comparisonStore.isLoading}
    >
      {actionLabel}
    </button>
    <div class="wallet-row">{@render wallet?.()}</div>
  </div>
</form>

<style>
  .swap-tokens {
    display: grid;
    place-items: center;
    justify-self: center;
    width: 44px;
    height: 44px;
    padding: 0;
    font-size: 1.375rem;
    line-height: 1;
    letter-spacing: 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
  }
  .swap-tokens:hover:not(:disabled) {
    color: var(--text);
    background: var(--bg-hover);
  }
  button.balance-display {
    min-width: 0;
    border: 0;
    background: transparent;
    padding: 0 0.375rem;
    text-align: right;
    text-transform: none;
    letter-spacing: normal;
  }
  button.balance-display:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  button.balance-display:focus-visible {
    outline-offset: -2px;
  }
  .balance-actions,
  .balance-shortcuts {
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }
  .balance-shortcuts {
    flex: none;
  }
  button.balance-percentage {
    min-width: 44px;
    font-variant-numeric: tabular-nums;
  }
  .compare-form {
    margin-bottom: 0;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .submit-btn {
    width: 100%;
    padding: 0.25rem 0.5rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border-light);
    cursor: pointer;
    font-size: 0.875rem;
    font-weight: 600;
    font-family: inherit;
    line-height: 1.2;
    text-transform: none;
    letter-spacing: normal;
    transition: background 0.1s;
  }
  .swap-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.375rem;
    align-items: start;
  }
  .wallet-row {
    display: grid;
    min-width: 0;
    gap: 0;
  }

  .submit-btn:hover:not(:disabled) {
    background: var(--bg-hover);
    border-color: var(--border);
  }

  .submit-btn:focus {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: 2px;
  }

  .submit-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .balance-display {
    font-size: 0.75rem;
    color: var(--text-muted, #666);
    margin-top: 0.1rem;
  }
</style>
