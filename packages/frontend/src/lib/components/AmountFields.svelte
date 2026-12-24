<script lang="ts">
  /**
   * AmountFields — sell/receive two-field amount input with direction toggle.
   * Ports behavior from src/client/amount-fields.ts.
   */
  import { formStore, type TokenInfo } from "../stores/formStore.svelte.js";
  import { comparisonStore, type Quote } from "../stores/comparisonStore.svelte.js";
  import type { Snippet } from "svelte";

  let {
    chain,
    sellToken,
    buyToken,
    reverse,
    sellBalance,
    buyBalance,
    conversion = false,
    metadataFailed = false,
  }: {
    chain?: Snippet;
    sellToken?: Snippet<[HTMLDivElement | null]>;
    buyToken?: Snippet<[HTMLDivElement | null]>;
    reverse?: Snippet<[() => void]>;
    sellBalance?: Snippet;
    buyBalance?: Snippet;
    conversion?: boolean;
    metadataFailed?: boolean;
  } = $props();

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  let sellField = $state<HTMLDivElement | null>(null);
  let buyField = $state<HTMLDivElement | null>(null);
  type AmountSide = "sell" | "receive";
  let copyResult = $state<{ side: AmountSide; amount: string; status: string } | null>(null);
  let copyRequest = 0;

  let isProgrammaticUpdate = $state(false);
  let reversedAmount = $state.raw<{
    from: TokenInfo;
    to: TokenInfo;
    mode: typeof formStore.mode;
    exactAmount: string;
    amount: string;
    previousQuotes: Quote[];
  } | null>(null);

  // ---------------------------------------------------------------------------
  // Derived
  // ---------------------------------------------------------------------------

  let isExactIn = $derived(formStore.mode === "exactIn");
  let fromSymbol = $derived(formStore.fromToken?.symbol ?? "");
  let toSymbol = $derived(formStore.toToken?.symbol ?? "");

  const inputLabel = $derived(conversion ? "YOU SEND" : "YOU SELL");
  let sellLabel = $derived(fromSymbol ? `${inputLabel} ${fromSymbol}` : inputLabel);
  let receiveLabel = $derived(toSymbol ? `YOU RECEIVE ${toSymbol}` : "YOU RECEIVE");
  const quote = $derived.by(() => {
    const active = comparisonStore.activeQuote;
    return active &&
      active.chainId === formStore.chainId &&
      active.mode === formStore.mode &&
      active.amount === formStore.exactAmount &&
      active.from.toLowerCase() === formStore.fromToken?.address.toLowerCase() &&
      active.to.toLowerCase() === formStore.toToken?.address.toLowerCase() &&
      BigInt(active.input_amount_raw) > 0n &&
      BigInt(active.output_amount_raw) > 0n
      ? active
      : null;
  });
  const carriedAmount = $derived.by(() => {
    const previous = reversedAmount;
    return previous &&
      previous.from === formStore.fromToken &&
      previous.to === formStore.toToken &&
      previous.mode === formStore.mode &&
      previous.exactAmount === formStore.exactAmount &&
      /[1-9]/.test(previous.amount) &&
      previous.previousQuotes === comparisonStore.quotes
      ? previous.amount
      : "";
  });
  const sellValue = $derived(
    isExactIn
      ? formStore.sellAmount
      : conversion
        ? formStore.receiveAmount
        : (quote?.input_amount ?? carriedAmount)
  );
  const receiveValue = $derived(
    isExactIn
      ? conversion
        ? formStore.sellAmount
        : (quote?.output_amount ?? carriedAmount)
      : formStore.receiveAmount
  );
  const computedPlaceholder = $derived.by(() => {
    if (conversion || !formStore.hasTradeInputs) return "—";
    if (!metadataFailed && (!formStore.canSubmit || comparisonStore.isLoading)) return "Loading…";
    return "No quote";
  });
  const showPreviousAmount = $derived(!conversion && !quote && Boolean(carriedAmount));

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /**
   * Format a quote amount for display: ≤8 decimals, trim trailing zeros.
   */
  export function formatQuoteAmount(value: string | number): string {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return "";
    let formatted = num.toFixed(8);
    if (formatted.includes(".")) {
      formatted = formatted.replace(/0+$/, "").replace(/\.$/, "");
    }
    return formatted;
  }

  // ---------------------------------------------------------------------------
  // Event handlers
  // ---------------------------------------------------------------------------

  async function copyAmount(side: AmountSide, amount: string): Promise<void> {
    if (!amount) return;
    const request = ++copyRequest;
    copyResult = null;
    let status = "Copied";
    try {
      await navigator.clipboard.writeText(amount);
    } catch {
      status = "Copy failed";
    }
    if (request === copyRequest) copyResult = { side, amount, status };
  }

  function handleSellFocus(): void {
    if (isProgrammaticUpdate) return;
    if (formStore.mode !== "exactIn") {
      setMode("exactIn");
    }
  }

  function handleReceiveFocus(): void {
    if (isProgrammaticUpdate) return;
    if (formStore.mode !== "exactOut") {
      setMode("exactOut");
    }
  }

  function handleSellInput(e: Event): void {
    if (isProgrammaticUpdate) return;
    reversedAmount = null;
    const target = e.target as HTMLInputElement;
    if (formStore.mode !== "exactIn") {
      formStore.mode = "exactIn";
    }
    formStore.sellAmount = target.value;
  }

  function handleReceiveInput(e: Event): void {
    if (isProgrammaticUpdate) return;
    reversedAmount = null;
    const target = e.target as HTMLInputElement;
    if (formStore.mode !== "exactOut") {
      formStore.mode = "exactOut";
    }
    formStore.receiveAmount = target.value;
  }

  function setMode(mode: "exactIn" | "exactOut"): void {
    if (mode === formStore.mode) return;
    if (mode === "exactIn") formStore.sellAmount = sellValue;
    else formStore.receiveAmount = receiveValue;
    reversedAmount = null;
    formStore.mode = mode;
  }

  function reverseTrade(): void {
    const { fromToken, toToken } = formStore;
    if (!fromToken || !toToken) return;
    const sell = sellValue;
    const receive = receiveValue;
    reversedAmount = {
      from: toToken,
      to: fromToken,
      mode: formStore.mode,
      exactAmount: isExactIn ? receive : sell,
      amount: isExactIn ? sell : receive,
      previousQuotes: comparisonStore.quotes,
    };
    formStore.fromToken = toToken;
    formStore.toToken = fromToken;
    formStore.sellAmount = receive;
    formStore.receiveAmount = sell;
  }
</script>

{#snippet amountCopy(side: AmountSide, value: string, label: string)}
  {@const status =
    copyResult?.side === side && copyResult.amount === value ? copyResult.status : ""}
  <button
    type="button"
    class="amount-copy"
    aria-label={label}
    title={status || label}
    disabled={!value}
    onclick={() => copyAmount(side, value)}
  >
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {#if status === "Copied"}
        <path d="m5 12 4 4L19 6" />
      {:else if status === "Copy failed"}
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v4m0 4h.01" />
      {:else}
        <path d="M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
        <rect x="3" y="7" width="14" height="14" rx="3" />
      {/if}
    </svg>
  </button>
  <span class="amount-copy-status" role="status">{status}</span>
{/snippet}

<div class="amount-fields">
  <div class="trade-options">
    <div class="mode-toggle-row">
      <button
        class={`mode-btn${isExactIn ? " active" : ""}`}
        type="button"
        onclick={() => setMode("exactIn")}
        aria-pressed={isExactIn}
      >
        Exact Input
      </button>
      <button
        class={`mode-btn${!isExactIn ? " active" : ""}`}
        type="button"
        onclick={() => setMode("exactOut")}
        aria-pressed={!isExactIn}
      >
        Exact Output
      </button>
    </div>
    {@render chain?.()}
  </div>

  <div class="token-pair">
    <div
      class="amount-group"
      bind:this={sellField}
      class:active={isExactIn}
      class:computed={!isExactIn}
    >
      <div class="amount-heading">
        <label class="amount-label" for="sell-amount">{conversion ? "Send" : "Sell"}</label>
        {#if !isExactIn && showPreviousAmount}<span class="amount-meta">Previous amount</span>{/if}
      </div>
      <div class="amount-token">
        {@render sellToken?.(sellField)}
      </div>
      {@render sellBalance?.()}
      <div class="amount-input-row">
        <input
          id="sell-amount"
          class="amount-input"
          type="number"
          min="0"
          step="any"
          placeholder={isExactIn ? "Enter amount" : computedPlaceholder}
          value={sellValue}
          readonly={!isExactIn}
          onfocus={handleSellFocus}
          oninput={handleSellInput}
          aria-label={sellLabel}
        />
        {@render amountCopy(
          "sell",
          sellValue,
          conversion ? "Copy send amount" : "Copy sell amount"
        )}
      </div>
    </div>

    {#if reverse}
      <div class="swap-seam">
        {@render reverse(reverseTrade)}
      </div>
    {/if}

    <div
      class="amount-group"
      bind:this={buyField}
      class:active={!isExactIn}
      class:computed={isExactIn}
    >
      <div class="amount-heading">
        <label class="amount-label" for="receive-amount">{conversion ? "Receive" : "Buy"}</label>
        {#if isExactIn && showPreviousAmount}<span class="amount-meta">Previous amount</span>{/if}
      </div>
      <div class="amount-token">
        {@render buyToken?.(buyField)}
      </div>
      {@render buyBalance?.()}
      <div class="amount-input-row">
        <input
          id="receive-amount"
          class="amount-input"
          type="number"
          min="0"
          step="any"
          placeholder={isExactIn ? computedPlaceholder : "Enter amount"}
          value={receiveValue}
          readonly={isExactIn}
          onfocus={handleReceiveFocus}
          oninput={handleReceiveInput}
          aria-label={receiveLabel}
        />
        {@render amountCopy(
          "receive",
          receiveValue,
          conversion ? "Copy receive amount" : "Copy buy amount"
        )}
      </div>
    </div>
  </div>
</div>

<style>
  .amount-fields {
    display: grid;
    gap: var(--section-gap);
  }
  .trade-options {
    display: grid;
    grid-template-columns: minmax(max-content, 2fr) minmax(0, 1fr);
    align-items: center;
    gap: var(--section-gap);
  }
  .token-pair {
    --swap-switch-size: 44px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--control-gap);
  }

  .swap-seam {
    position: relative;
    z-index: 1;
    block-size: 0;
  }

  .swap-seam > :global(button) {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 50%;
    translate: -50% -50%;
  }

  .amount-group {
    position: relative;
    display: grid;
    grid-template-columns: 3.25rem minmax(0, 1fr);
    min-width: 0;
    padding-inline: var(--card-inset);
    background: var(--bg-muted);
    border: var(--panel-border) solid var(--border-light);
  }
  /* Keep the switch clear of the two text rows with the same gap as the other cards. */
  .amount-group:has(+ .swap-seam) {
    padding-block-end: var(--control-gap);
  }
  .swap-seam + .amount-group {
    padding-block-start: var(--control-gap);
  }
  .amount-group.active {
    border-color: var(--border);
  }
  .amount-meta {
    font-size: 0.6875rem;
    line-height: 1;
    color: var(--text-muted);
  }
  .amount-heading {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: 44px;
  }
  .amount-group > :global(.balance-display),
  .amount-group > :global(.balance-actions) {
    grid-column: 1 / -1;
    justify-self: end;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .amount-label {
    font-size: 1rem;
    line-height: 1.25;
    color: var(--text-muted);
    margin: 0;
  }

  .amount-token {
    min-width: 0;
  }
  .amount-input-row {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px;
    /* Keep the input padding inside the card inset so the amount aligns with its label. */
    margin-inline-start: calc(-1 * var(--card-inset));
  }

  .amount-copy {
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
  }
  .amount-copy:enabled {
    cursor: pointer;
  }
  .amount-copy:enabled:hover {
    background: var(--bg-hover);
    color: var(--text);
  }
  .amount-copy:focus-visible {
    outline-offset: -3px;
  }
  .amount-copy:disabled {
    opacity: 0.5;
  }
  .amount-copy-status {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  input.amount-input {
    min-width: 0;
    width: 100%;
    padding: 0 var(--card-inset);
    border: 0;
    background: transparent;
    color: var(--text);
    font: 650 1.375rem/1.2 system-ui;
    font-variant-numeric: tabular-nums;
  }
  input.amount-input[readonly] {
    text-overflow: ellipsis;
  }
  @media (max-width: 600px) {
    .amount-input-row input.amount-input {
      font-size: 1.25rem !important;
    }
  }

  .amount-input[readonly] {
    cursor: default;
  }

  /* Hide number input spinners */
  .amount-input::-webkit-outer-spin-button,
  .amount-input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }
  .amount-input[type="number"] {
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .mode-toggle-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(max-content, 1fr));
    gap: var(--section-gap);
  }

  .mode-btn {
    padding: 0.25rem 0.375rem;
    background: var(--bg-card);
    border: 0;
    cursor: pointer;
    font-size: 0.9375rem;
    font-weight: 600;
    font-family: inherit;
    color: var(--text, #000);
    text-transform: none;
    letter-spacing: normal;
    transition: background 0.1s;
  }

  .mode-btn.active {
    background: var(--accent, #0055ff);
    color: var(--text-inverse, #fff);
    border-color: var(--accent, #0055ff);
  }

  .mode-btn:hover:not(.active) {
    background: var(--bg-hover, #e0e0e0);
  }

  .mode-btn:focus {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: 1px;
    z-index: 1;
    position: relative;
  }
  @media (max-width: 375px) {
    .amount-group {
      grid-template-columns: 2.5rem minmax(0, 1fr);
    }
    .amount-label {
      font-size: 0.875rem;
    }
    .trade-options {
      grid-template-columns: minmax(0, 1fr);
    }
    .mode-btn {
      font-size: 0.875rem;
    }
  }
</style>
