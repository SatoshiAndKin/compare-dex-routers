<script lang="ts">
  /**
   * TokenInput — searchable token autocomplete input.
   * Ports behavior from src/client/autocomplete.ts (form parts).
   * Also handles unrecognized 0x address detection via tokenListStore.
   */
  import { isNativeToken } from "../native.js";
  import { formStore, type TokenInfo } from "../stores/formStore.svelte.js";
  import { tokensStore } from "../stores/tokensStore.svelte.js";
  import { blockedTokenMessage, tokenListStore } from "../stores/tokenListStore.svelte.js";
  import UnrecognizedTokenModal from "./UnrecognizedTokenModal.svelte";
  import InfoPopover from "./InfoPopover.svelte";
  import DisclosureChevron from "./DisclosureChevron.svelte";
  import DropdownPanel from "./DropdownPanel.svelte";
  import { flushSync, onMount } from "svelte";

  // ---------------------------------------------------------------------------
  // Props
  // ---------------------------------------------------------------------------

  interface Props {
    type: "from" | "to";
    dropdownAnchor?: HTMLElement | null;
  }

  let { type, dropdownAnchor }: Props = $props();

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  let inputValue = $state("");
  let dropdownVisible = $state(false);
  const listId = $props.id();
  let query = $state("");
  let activeIndex = $state(-1);
  let dropdown = $state<{ handleKeydown(event: KeyboardEvent): void } | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let containerEl = $state<HTMLElement | null>(null);
  let copyResult = $state<{ address: string; status: "copied" | "failed" } | null>(null);
  let pendingCurrentSideToken = $state<TokenInfo | null>(null);

  /** Track whether this TokenInput instance opened the unrecognized-token modal */
  let openedModal = $state(false);

  // ---------------------------------------------------------------------------
  // Derived
  // ---------------------------------------------------------------------------

  let currentToken = $derived(type === "from" ? formStore.fromToken : formStore.toToken);
  const copied = $derived(
    copyResult?.address === currentToken?.address && copyResult?.status === "copied"
  );
  const copyFailed = $derived(
    copyResult?.address === currentToken?.address && copyResult?.status === "failed"
  );
  const block = $derived(tokenListStore.blocksToken(formStore.chainId, inputValue.trim()));

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** The input shows the token label; token details contain the full address. */
  function formatTokenDisplay(symbol: string): string {
    return symbol || "Token";
  }

  async function copyAddress(): Promise<void> {
    const address = currentToken?.address;
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      copyResult = { address, status: "copied" };
    } catch {
      copyResult = { address, status: "failed" };
    }
  }

  /** Normalize address for comparison */
  function normalizeAddress(value: string): string {
    const lower = value.toLowerCase();
    return lower.startsWith("0x") ? lower.slice(2) : lower;
  }

  /** Check whether a value looks like a full ERC-20 address */
  function isAddressLike(value: string): boolean {
    return /^0x[a-fA-F0-9]{40}$/.test(value.trim());
  }

  /** Find token matches for autocomplete */
  function findMatches(query: string): TokenInfo[] {
    const q = query.trim().toLowerCase();
    const tokens = tokensStore.getForChain(formStore.chainId);
    if (!q) return tokens.slice(0, 20);
    const normalizedQ = normalizeAddress(q);

    return tokens
      .filter((token) => {
        const symbol = (token.symbol ?? "").toLowerCase();
        const name = (token.name ?? "").toLowerCase();
        const address = (token.address ?? "").toLowerCase();
        const normalizedAddr = normalizeAddress(address);
        return (
          symbol.includes(q) ||
          name.includes(q) ||
          address.includes(q) ||
          normalizedAddr.includes(normalizedQ)
        );
      })
      .sort((a, b) => Number(b.symbol.toLowerCase() === q) - Number(a.symbol.toLowerCase() === q))
      .slice(0, 20);
  }

  const matches = $derived(dropdownVisible ? findMatches(query) : []);

  function openDropdown(): void {
    if (dropdownVisible) return;
    query = currentToken ? "" : inputValue;
    dropdownVisible = true;
    void tokensStore.fetchIfNeeded();
    void tokenListStore.refreshBlockedTokens();
  }

  /** Select a token and update store, swapping sides when the new selection duplicates the opposite side */
  function selectToken(token: TokenInfo): void {
    if (tokenListStore.blocksToken(formStore.chainId, token.address)) {
      inputValue = token.address;
      hideDropdown();
      return;
    }
    copyResult = null;
    const currentSideToken =
      pendingCurrentSideToken ?? (type === "from" ? formStore.fromToken : formStore.toToken);
    const otherSideToken = type === "from" ? formStore.toToken : formStore.fromToken;
    const normalizedSelectedAddress = normalizeAddress(token.address);

    if (type === "from") {
      formStore.fromToken = token;
      if (
        otherSideToken !== null &&
        normalizeAddress(otherSideToken.address) === normalizedSelectedAddress
      ) {
        formStore.toToken = currentSideToken;
      }
    } else {
      formStore.toToken = token;
      if (
        otherSideToken !== null &&
        normalizeAddress(otherSideToken.address) === normalizedSelectedAddress
      ) {
        formStore.fromToken = currentSideToken;
      }
    }

    inputValue = formatTokenDisplay(token.symbol);
    hideDropdown();
    pendingCurrentSideToken = null;
  }

  async function selectOption(token: TokenInfo): Promise<void> {
    const currentQuery = query;
    await tokenListStore.refreshBlockedTokens();
    if (dropdownVisible && query === currentQuery && token.chainId === formStore.chainId)
      selectToken(token);
  }

  function hideDropdown(): void {
    dropdownVisible = false;
    activeIndex = -1;
  }

  function clearToken(): void {
    copyResult = null;
    inputValue = "";
    pendingCurrentSideToken = null;
    hideDropdown();
    openedModal = false;
    tokenListStore.unrecognizedModal = null;

    if (type === "from") {
      formStore.fromToken = null;
    } else {
      formStore.toToken = null;
    }

    inputEl?.focus();
    hideDropdown();
  }

  function handleClearMousedown(e: MouseEvent): void {
    e.preventDefault();
  }

  // ---------------------------------------------------------------------------
  // Event handlers
  // ---------------------------------------------------------------------------

  async function handleInput(e: Event): Promise<void> {
    const target = e.target as HTMLInputElement;
    inputValue = target.value;
    dropdownVisible = true;
    query = inputValue;
    activeIndex = -1;
    copyResult = null;

    if (pendingCurrentSideToken === null) {
      pendingCurrentSideToken = type === "from" ? formStore.fromToken : formStore.toToken;
    }

    // Clear the store token when input changes manually
    if (type === "from") {
      formStore.fromToken = null;
    } else {
      formStore.toToken = null;
    }

    await tokensStore.fetchIfNeeded();

    // Immediate detection: if a full 42-char address is typed, check it
    const trimmed = inputValue.trim();
    if (isAddressLike(trimmed)) {
      await tokenListStore.refreshBlockedTokens();
      if (matches.length !== 0 || inputValue.trim() !== trimmed) return;
      // Short delay to avoid firing on every keystroke
      setTimeout(() => {
        if (inputValue.trim() === trimmed) {
          void checkUnrecognizedAddress(trimmed);
        }
      }, 100);
    }
  }

  function handleBlur(event: FocusEvent): void {
    const trimmed = inputValue.trim();
    if (isAddressLike(trimmed) && matches.length === 0) {
      void checkUnrecognizedAddress(trimmed);
    }
    if (
      event.relatedTarget instanceof Node &&
      !document.getElementById(listId)?.contains(event.relatedTarget)
    )
      hideDropdown();
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (
      currentToken &&
      dropdownVisible &&
      !query &&
      (event.key === "Backspace" || event.key === "Delete")
    ) {
      event.preventDefault();
      clearToken();
      return;
    }
    if (!dropdownVisible && (event.key === "ArrowDown" || event.key === "ArrowUp"))
      flushSync(openDropdown);
    dropdown?.handleKeydown(event);
  }

  function fitTokenTitle(title: HTMLDivElement, hasName: boolean) {
    const identity = title.firstElementChild;
    const address = title.lastElementChild;
    if (!identity || !address) return;

    let named = hasName;
    const position = () => {
      const separator = named ? identity.nextElementSibling : null;
      const gap = Number.parseFloat(getComputedStyle(title).columnGap);
      const width =
        identity.getBoundingClientRect().width +
        address.getBoundingClientRect().width +
        (separator?.getBoundingClientRect().width ?? 0) +
        gap * (separator ? 2 : 1);
      title.toggleAttribute("data-stacked", width > title.getBoundingClientRect().width);
    };

    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(title);
    observer?.observe(identity);
    observer?.observe(address);
    position();
    return {
      update(value: boolean) {
        named = value;
        position();
      },
      destroy() {
        observer?.disconnect();
      },
    };
  }

  function handleOutsidePointer(e: PointerEvent): void {
    if (!dropdownVisible) return;
    if (!containerEl) return;
    const target = e.target as Node;
    if (containerEl.contains(target)) return;
    hideDropdown();
  }

  // ---------------------------------------------------------------------------
  // Unrecognized token detection
  // ---------------------------------------------------------------------------

  /**
   * Check whether the current input address is recognised.
   * If not, open the UnrecognizedTokenModal for this input type.
   */
  async function checkUnrecognizedAddress(trimmed: string): Promise<void> {
    const chainId = formStore.chainId;
    await tokenListStore.refreshBlockedTokens();
    if (formStore.chainId !== chainId || inputValue.trim() !== trimmed) return;
    if (tokenListStore.blocksToken(chainId, trimmed)) {
      hideDropdown();
      return;
    }
    if (
      tokenListStore.unrecognizedModal?.address === trimmed &&
      tokenListStore.unrecognizedModal?.targetType === type
    )
      return;
    const found = tokenListStore.findToken(trimmed, chainId);

    if (found) {
      // Auto-select the recognised token
      selectToken({ ...found, chainId: found.chainId });
    } else {
      hideDropdown();
      openedModal = true;
      tokenListStore.unrecognizedModal = { address: trimmed, chainId, targetType: type };
    }
  }

  /**
   * When the unrecognized-token modal closes (null) and this input opened it,
   * check whether a matching token was saved and auto-select it.
   */
  $effect(() => {
    const modal = tokenListStore.unrecognizedModal;
    if (modal !== null || !openedModal) return;

    openedModal = false;
    const addr = inputValue.trim();
    if (!addr) return;

    const found = tokenListStore.findToken(addr, formStore.chainId);
    if (found) {
      selectToken({ ...found, chainId: found.chainId });
    }
  });

  // Sync input value when store token changes externally
  $effect(() => {
    const token = type === "from" ? formStore.fromToken : formStore.toToken;
    if (token && tokenListStore.blocksToken(formStore.chainId, token.address)) {
      inputValue = token.address;
      pendingCurrentSideToken = null;
      if (type === "from") formStore.fromToken = null;
      else formStore.toToken = null;
    } else if (token) {
      const expected = formatTokenDisplay(token.symbol);
      if (inputValue !== expected) {
        inputValue = expected;
      }
    } else if (!inputValue) {
      // cleared externally
    }
  });

  onMount(() => {
    // Prefetch tokens in background
    tokensStore.fetchIfNeeded().catch(() => {});
  });
</script>

<svelte:window onpointerdown={handleOutsidePointer} />

<div class="token-input-wrapper" bind:this={containerEl}>
  <label class="token-input-field">
    {#if currentToken?.logoURI}
      <img
        class="token-icon-selected"
        src={currentToken.logoURI}
        alt=""
        onerror={(e) => {
          (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
        }}
      />
    {:else}
      <span class="token-icon-selected" aria-hidden="true">{currentToken?.symbol?.[0] ?? ""}</span>
    {/if}
    <div class="token-name">
      <input
        bind:this={inputEl}
        class="token-input"
        type="text"
        placeholder={type === "from" ? "Sell token..." : "Receive token..."}
        value={dropdownVisible ? query : inputValue}
        oninput={handleInput}
        onfocus={openDropdown}
        onclick={openDropdown}
        onkeydown={handleKeydown}
        onblur={handleBlur}
        autocomplete="off"
        aria-label={type === "from" ? "From token" : "To token"}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={dropdownVisible}
        aria-invalid={block ? true : undefined}
        aria-describedby={block ? listId + "-blocked" : undefined}
        aria-controls={dropdownVisible ? listId : undefined}
        aria-activedescendant={matches[activeIndex] ? `${listId}-${activeIndex}` : undefined}
      />
      {#if currentToken && !dropdownVisible}
        <span class="selected-symbol" aria-hidden="true">{inputValue}</span>
      {/if}
    </div>
    <DisclosureChevron open={dropdownVisible} />
  </label>

  {#snippet clearButton()}
    <button
      type="button"
      class="clear-token-button icon-button"
      aria-label={type === "from" ? "Clear from token" : "Clear to token"}
      onmousedown={handleClearMousedown}
      onclick={clearToken}
    >
      ×
    </button>
  {/snippet}

  <div class="token-info">
    {#if currentToken}
      <InfoPopover label={type === "from" ? "Sell token details" : "Buy token details"} wide>
        <span class="selected-token-details">
          <strong>
            {currentToken.symbol}{isNativeToken(currentToken.address) ? " · Native" : ""}
          </strong>
          <span class="selected-token-address">{currentToken.address}</span>
          <button
            type="button"
            class="copy-address-button icon-button"
            aria-label={`Copy ${type} token address`}
            title={copied ? "Copied" : copyFailed ? "Retry copy" : "Copy address"}
            onclick={copyAddress}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              {#if copied}
                <path d="m5 12 4 4L19 6" />
              {:else}
                <path d="M9 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
                <rect x="3" y="7" width="14" height="14" rx="3" />
              {/if}
            </svg>
            <span class="copy-status" role="status">
              {copied ? "Copied" : copyFailed ? "Retry" : "Copy"}
            </span>
          </button>
        </span>
        {#if copyFailed}<span class="copy-error" role="alert">
            Could not copy. Select and copy the full address.
          </span>{/if}
      </InfoPopover>
    {:else if inputValue.trim()}
      {@render clearButton()}
    {/if}
  </div>

  {#if block}
    <p class="blocked-token-warning" role="alert" id={listId + "-blocked"}>
      {blockedTokenMessage(block)}
      <a href={block.url} target="_blank" rel="noreferrer">Source</a>
    </p>
  {/if}

  {#if dropdownVisible}
    <DropdownPanel
      bind:this={dropdown}
      anchor={dropdownAnchor ?? containerEl}
      id={listId}
      label={type === "from" ? "Sell tokens" : "Receive tokens"}
      options={matches}
      getKey={(token) => normalizeAddress(token.address)}
      selectedKey={currentToken ? normalizeAddress(currentToken.address) : undefined}
      bind:activeIndex
      {query}
      emptyMessage={tokensStore.isLoading ? "Loading tokens…" : "No tokens match"}
      onSelect={selectOption}
      onDismiss={hideDropdown}
    >
      {#snippet option(token)}
        {@const name = token.name?.trim()}
        {@const hasName = Boolean(name && name !== token.symbol)}
        <div class="autocomplete-meta">
          <div class="autocomplete-title" use:fitTokenTitle={hasName}>
            <span class="autocomplete-identity">
              {#if token.logoURI}
                <img
                  class="autocomplete-logo"
                  src={token.logoURI}
                  alt=""
                  loading="lazy"
                  onerror={(e) => {
                    (e.target as HTMLImageElement).style.visibility = "hidden";
                  }}
                />
              {:else}
                <span class="autocomplete-logo autocomplete-logo-placeholder"></span>
              {/if}
              <span class="autocomplete-symbol">{token.symbol}</span>
            </span>
            {#if hasName}
              <span class="autocomplete-separator">-</span>
            {/if}
            <span class="autocomplete-addr">{token.address}</span>
          </div>
          {#if hasName}
            <div class="autocomplete-name">{name}</div>
          {/if}
        </div>
      {/snippet}
    </DropdownPanel>
  {/if}
</div>

<!-- Render modal only for this input type to avoid double-rendering -->
{#if tokenListStore.unrecognizedModal?.targetType === type}
  <UnrecognizedTokenModal />
{/if}

<style>
  .blocked-token-warning {
    grid-column: 1 / -1;
    margin: 0;
    color: var(--warning);
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }

  .selected-token-details {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 0.5rem;
  }
  .selected-token-details strong {
    grid-column: 1 / -1;
  }
  .selected-token-address {
    min-width: 0;
    margin: 0;
    color: var(--text-muted);
    font: 0.75rem/1.5 monospace;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .copy-address-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    grid-column: 2;
    width: 44px;
    height: 44px;
    padding: 0;
    color: var(--text-muted);
    background: transparent;
    cursor: pointer;
  }
  .copy-address-button:hover {
    color: var(--text);
    background: var(--bg-hover);
  }
  .copy-address-button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  @media (max-width: 600px) {
    .selected-token-details strong {
      grid-column: 1;
    }
    .selected-token-address {
      grid-column: 1 / -1;
    }
    .copy-address-button {
      grid-row: 1;
    }
  }
  .copy-status {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .copy-error {
    font-size: 0.75rem;
    color: var(--error);
    margin-top: 0.25rem;
  }
  .token-input-wrapper {
    position: static;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px;
    column-gap: var(--control-gap);
    width: 100%;
    min-height: 44px;
  }

  .token-input-field {
    display: flex;
    align-items: center;
    min-width: 0;
    margin: 0;
    padding-inline-start: var(--section-gap);
    background: var(--bg-input);
    outline: var(--input-border);
    outline-offset: -1px;
    cursor: pointer;
    font: inherit;
    letter-spacing: inherit;
    text-transform: none;
  }

  .token-icon-selected {
    width: 1rem;
    height: 1rem;
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
  }
  span.token-icon-selected {
    display: grid;
    place-items: center;
    background: var(--icon-bg);
    color: var(--text-muted);
    font-size: 0.625rem;
    font-weight: 700;
  }
  .token-name {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .token-name > * {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .selected-symbol {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    align-self: center;
    padding-inline-start: 0.25rem;
    overflow: hidden;
    overflow-wrap: anywhere;
    pointer-events: none;
    font-weight: 650;
    line-height: 1.125;
  }
  @media (max-width: 375px) {
    .selected-symbol {
      font-size: 0.875rem;
      letter-spacing: -0.02em;
    }
  }
  .token-name:has(.selected-symbol) .token-input:not(:focus) {
    color: transparent;
  }
  .token-input:focus + .selected-symbol {
    visibility: hidden;
  }
  .token-input-field .token-input {
    padding: 0.25rem 0 0.25rem 0.25rem;
    border: none;
    background: transparent;
    color: var(--text, #000);
    font-size: 1rem;
    font-weight: 650;
    font-family: inherit;
    min-width: 0;
  }
  .token-input-field > :global(.disclosure-chevron) {
    width: 1.25rem;
    height: 1.25rem;
    margin-inline: 0.75rem;
    color: var(--text-muted);
  }

  .clear-token-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    min-width: 44px;
    height: 44px;
    padding: 0;
    border-radius: 0;
    background: transparent;
    color: var(--text, #000);
    font: inherit;
    font-size: 1.25rem;
    line-height: 1;
    cursor: pointer;
    flex-shrink: 0;
  }

  .clear-token-button:hover {
    background: var(--bg-hover, #f0f0f0);
  }

  .clear-token-button:focus-visible {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: -2px;
  }

  .token-input:focus {
    outline: none;
  }

  .token-input-field:focus-within {
    outline: 2px solid var(--accent, #0055ff);
    outline-offset: -2px;
  }

  .autocomplete-logo {
    align-self: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
  }

  .autocomplete-logo-placeholder {
    background: var(--icon-bg, #e0e0e0);
  }

  .autocomplete-meta {
    min-width: 0;
    flex: 1;
    container-type: inline-size;
    overflow-wrap: anywhere;
  }

  .autocomplete-title {
    display: flex;
    align-items: baseline;
    column-gap: 0.375rem;
    color: var(--text-muted, #666);
    line-height: 1.4;
  }

  .autocomplete-title:global([data-stacked]) {
    flex-direction: column;
    align-items: flex-start;
  }

  .autocomplete-title:global([data-stacked]) .autocomplete-separator {
    /* Keep its width measurable when deciding whether the title fits again. */
    position: absolute;
    visibility: hidden;
  }

  .autocomplete-title > * {
    flex: none;
  }

  .autocomplete-identity {
    display: inline-flex;
    align-items: baseline;
    gap: 0.375rem;
    max-width: 100%;
  }

  .autocomplete-symbol {
    color: var(--text, #000);
    font-weight: 600;
    font-size: 0.9rem;
  }

  .autocomplete-name {
    color: var(--text-muted, #666);
    font-size: 0.9375rem;
  }

  .autocomplete-addr {
    display: inline-block;
    font-family: monospace;
    /* Fit all 42 address characters when the whole address moves to its own line. */
    font-size: min(clamp(0.625rem, 1.5vw, 0.75rem), 3.85cqi);
    white-space: nowrap;
  }
</style>
