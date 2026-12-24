<script lang="ts">
  import {
    MAX_QUOTE_HOPS,
    MIN_QUOTE_HOPS,
    preferencesStore,
  } from "../stores/preferencesStore.svelte.js";

  const inputId = $props.id();
  const current = $derived(preferencesStore.maxHops);
  let draft = $state<string | null>(null);
  let error = $state("");

  function update(value: number): void {
    error = preferencesStore.setMaxHops(value) ?? "";
    if (!error) draft = null;
  }

  function commitDraft(): void {
    if (draft === null) return;
    const text = draft.trim();
    update(/^\d+$/.test(text) ? Number(text) : NaN);
  }
</script>

<div class="hop-limit">
  <button
    class="icon-button"
    type="button"
    aria-label="Decrease hop limit"
    disabled={current <= MIN_QUOTE_HOPS}
    onclick={() => update(current - 1)}
  >
    −
  </button>
  <input
    type="range"
    min={MIN_QUOTE_HOPS}
    max={MAX_QUOTE_HOPS}
    step={1}
    value={current}
    aria-label="Hop limit slider"
    oninput={(event) => update(event.currentTarget.valueAsNumber)}
  />
  <input
    type="text"
    inputmode="numeric"
    aria-label="Maximum hops"
    aria-invalid={error && draft !== null ? true : undefined}
    aria-describedby={inputId}
    value={draft ?? String(current)}
    oninput={(event) => {
      draft = event.currentTarget.value;
      error = "";
    }}
    onfocus={(event) => event.currentTarget.select()}
    onblur={commitDraft}
    onkeydown={(event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitDraft();
      }
    }}
  />
  <button
    class="icon-button"
    type="button"
    aria-label="Increase hop limit"
    disabled={current >= MAX_QUOTE_HOPS}
    onclick={() => update(current + 1)}
  >
    +
  </button>
</div>
<p id={inputId}>Maximum hops for Flashprofits quotes on Ethereum.</p>
<p class="error" role="status">{error}</p>

<style>
  .hop-limit {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 44px 44px;
    align-items: center;
    gap: 0.5rem;
  }

  button,
  input {
    box-sizing: border-box;
    min-width: 0;
    width: 100%;
    min-height: 44px;
  }

  button,
  input[type="text"] {
    padding: 0;
    background: transparent;
    color: var(--text);
    font-size: 1rem;
    text-align: center;
  }

  input[type="text"] {
    border: var(--input-border);
    background: var(--bg-input);
  }
  button {
    font-size: 1.375rem;
  }

  button,
  input[type="range"] {
    cursor: pointer;
  }

  button:disabled {
    cursor: default;
    opacity: 0.5;
  }

  input[type="range"] {
    margin: 0;
    accent-color: var(--accent);
  }

  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  p {
    margin: 0.375rem 0 0;
    color: var(--text-muted);
    font-size: 0.875rem;
  }

  .error {
    margin: 0;
    min-height: 1lh;
    color: var(--red);
  }
</style>
