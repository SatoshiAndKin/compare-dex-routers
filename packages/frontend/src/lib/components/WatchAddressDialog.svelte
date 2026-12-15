<script lang="ts">
  import { isAddress, type Address } from "viem";

  const {
    address,
    onAddressChange,
  }: { address: Address | null; onAddressChange: (address: Address | null) => void } = $props();
  const id = $props.id();
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let draft = $state("");
  let invalid = $state(false);

  export function open(): void {
    draft = address ?? "";
    invalid = false;
    dialog.showModal();
    input.select();
  }

  export function close(): void {
    if (dialog.open) dialog.close();
  }

  function watch(event: SubmitEvent): void {
    event.preventDefault();
    const value = draft.trim();
    if (!isAddress(value, { strict: false })) {
      invalid = true;
      input.focus();
      return;
    }
    onAddressChange(value);
    close();
  }

  function stop(): void {
    onAddressChange(null);
    close();
  }
</script>

<dialog bind:this={dialog} aria-labelledby="{id}-title">
  <form onsubmit={watch}>
    <h2 id="{id}-title">Watch an address</h2>
    <p>View token balances on the selected network. Connect a wallet to trade.</p>
    <label for="{id}-address">Wallet address</label>
    <input
      bind:this={input}
      bind:value={draft}
      id="{id}-address"
      type="text"
      placeholder="0x…"
      autocomplete="off"
      autocapitalize="none"
      spellcheck="false"
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? id + "-error" : undefined}
      oninput={() => (invalid = false)}
    />
    {#if invalid}
      <p id="{id}-error" class="error" role="alert">Enter a complete 0x wallet address.</p>
    {/if}
    <div class="actions">
      {#if address}
        <button type="button" onclick={stop}>Stop watching</button>
      {/if}
      <button type="button" onclick={close}>Cancel</button>
      <button type="submit" class="confirm">Watch address</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(28rem, calc(100% - 2rem));
    padding: 1rem;
    border: 2px solid var(--accent);
    background: var(--bg-card);
    color: var(--text);
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 65%);
  }

  form {
    display: grid;
    gap: 0.5rem;
  }

  h2,
  p {
    margin: 0;
  }

  p {
    color: var(--text-muted);
  }

  input {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    padding: 0.5rem;
    font-size: 1rem;
  }

  .error {
    color: var(--error);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.375rem;
    margin-top: 0.25rem;
  }

  .actions button {
    min-height: 44px;
    padding: 0.375rem 0.5rem;
    font: inherit;
    cursor: pointer;
    text-transform: none;
    letter-spacing: normal;
  }

  .confirm {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--text-inverse);
  }
</style>
