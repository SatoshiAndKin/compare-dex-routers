<script lang="ts">
  /**
   * AmountFields — sell/receive two-field amount input with direction toggle.
   * Ports behavior from src/client/amount-fields.ts.
   */
  import { formStore } from "../stores/formStore.svelte.js";
  import { comparisonStore } from "../stores/comparisonStore.svelte.js";
  import AmountCopy from "./AmountCopy.svelte";
  import type { Snippet } from "svelte";

  let {
    chain,
    sellToken,
    buyToken,
    reverse,
    sellBalance,
    buyBalance,
    conversion = false,
  }: {
    chain?: Snippet;
    sellToken?: Snippet<[HTMLDivElement | null]>;
    buyToken?: Snippet<[HTMLDivElement | null]>;
    reverse?: Snippet<[() => void]>;
    sellBalance?: Snippet;
    buyBalance?: Snippet;
    conversion?: boolean;
  } = $props();

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  let sellField = $state<HTMLDivElement | null>(null);
  let buyField = $state<HTMLDivElement | null>(null);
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
  const sellValue = $derived(
    isExactIn
      ? formStore.sellAmount
      : conversion
        ? formStore.receiveAmount
        : (quote?.input_amount ?? "")
  );
  const receiveValue = $derived(
    !isExactIn
      ? formStore.receiveAmount
      : conversion
        ? formStore.sellAmount
        : (quote?.output_amount ?? "")
  );

  function setMode(mode: "exactIn" | "exactOut"): void {
    if (mode === formStore.mode) return;
    if (mode === "exactIn") formStore.sellAmount = sellValue;
    else formStore.receiveAmount = receiveValue;
    formStore.mode = mode;
  }

  function reverseTrade(): void {
    const { fromToken, toToken } = formStore;
    if (!fromToken || !toToken) return;
    const sell = sellValue;
    const receive = receiveValue;
    formStore.fromToken = toToken;
    formStore.toToken = fromToken;
    formStore.sellAmount = receive;
    formStore.receiveAmount = sell;
  }
</script>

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
    <div class="amount-group" bind:this={sellField} class:active={isExactIn}>
      <div class="amount-heading">
        <span class="amount-label">{conversion ? "Send" : "Sell"}</span>
      </div>
      <div class="amount-token">
        {@render sellToken?.(sellField)}
      </div>
      {@render sellBalance?.()}
      {#if isExactIn}
        <div class="amount-input-row">
          <input
            id="sell-amount"
            class="amount-input"
            type="number"
            min="0"
            step="any"
            placeholder="Enter amount"
            value={sellValue}
            oninput={(event) => (formStore.sellAmount = event.currentTarget.value)}
            aria-label={sellLabel}
          />
          <AmountCopy
            value={sellValue}
            label={conversion ? "Copy send amount" : "Copy sell amount"}
          />
        </div>
      {/if}
    </div>

    {#if reverse}
      <div class="swap-seam">
        {@render reverse(reverseTrade)}
      </div>
    {/if}

    <div class="amount-group" bind:this={buyField} class:active={!isExactIn}>
      <div class="amount-heading">
        <span class="amount-label">{conversion ? "Receive" : "Buy"}</span>
      </div>
      <div class="amount-token">
        {@render buyToken?.(buyField)}
      </div>
      {@render buyBalance?.()}
      {#if !isExactIn}
        <div class="amount-input-row">
          <input
            id="receive-amount"
            class="amount-input"
            type="number"
            min="0"
            step="any"
            placeholder="Enter amount"
            value={receiveValue}
            oninput={(event) => (formStore.receiveAmount = event.currentTarget.value)}
            aria-label={receiveLabel}
          />
          <AmountCopy
            value={receiveValue}
            label={conversion ? "Copy receive amount" : "Copy buy amount"}
          />
        </div>
      {/if}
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
    row-gap: var(--control-gap);
    min-width: 0;
    padding: var(--control-gap) var(--card-inset);
    background: var(--bg-muted);
    border: var(--panel-border) solid var(--border-light);
  }
  .amount-group.active {
    border-color: var(--border);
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
    line-height: 1.125;
    color: var(--text-muted);
    margin: 0;
  }

  .amount-token,
  .amount-input-row {
    margin-inline-end: calc(-1 * var(--card-inset));
  }
  .amount-token {
    min-width: 0;
  }
  .amount-input-row {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px;
    column-gap: var(--control-gap);
    /* Keep the input padding inside the card inset so the amount aligns with its label. */
    margin-inline-start: calc(-1 * var(--card-inset));
  }

  input.amount-input {
    min-width: 0;
    width: 100%;
    padding: 0 var(--card-inset);
    border: 0;
    outline: var(--control-border);
    outline-offset: -1px;
    background: transparent;
    color: var(--text);
    font: 650 1.375rem/1.2 system-ui;
    font-variant-numeric: tabular-nums;
  }
  input.amount-input:focus {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  @media (max-width: 600px) {
    .amount-input-row input.amount-input {
      font-size: 1.25rem !important;
    }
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
    cursor: pointer;
    font-size: 0.9375rem;
    font-weight: 600;
    line-height: 1.25;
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
