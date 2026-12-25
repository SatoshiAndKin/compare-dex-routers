<script lang="ts">
  import type { Quote } from "../stores/comparisonStore.svelte.js";
  import { addressExplorer } from "../explorers.js";
  import { isNativeToken } from "../native.js";
  import { preferencesStore } from "../stores/preferencesStore.svelte.js";

  let { quote }: { quote: Quote } = $props();
  const explorer = $derived(preferencesStore.getExplorerUrl(quote.chainId));
  const symbols = $derived.by(() => {
    const names = new Map(
      quote.route?.nodes.map(({ address, symbol }) => [address.toLowerCase(), symbol])
    );
    names.set(quote.from.toLowerCase(), quote.from_symbol);
    names.set(quote.to.toLowerCase(), quote.to_symbol);
    return names;
  });
  const contracts = $derived.by(() => {
    const entries = new Map<string, { address: string; labels: string[] }>();
    function add(address: string, label: string) {
      const key = address.toLowerCase();
      const entry = entries.get(key);
      if (!entry) entries.set(key, { address, labels: [label] });
      else if (!entry.labels.includes(label)) entry.labels.push(label);
    }
    const { route, execution, wallet_setup: setup } = quote;
    add(quote.from, `Sell · ${quote.from_symbol}`);
    for (const node of route?.nodes ?? []) {
      const key = node.address.toLowerCase();
      if (key !== quote.to.toLowerCase() && !entries.has(key))
        add(node.address, node.symbol || "Intermediate token");
    }
    add(quote.to, `Buy · ${quote.to_symbol}`);
    for (const [index, edge] of (route?.edges ?? []).entries()) {
      for (const address of [edge.source, edge.target]) {
        if (!entries.has(address.toLowerCase())) add(address, "Intermediate token");
      }
      if (edge.address) add(edge.address, `Pool ${index + 1}`);
    }
    if (execution) add(execution.to, "Router");
    if (execution?.approval) {
      add(execution.approval.token, "Approval token");
      add(execution.approval.spender, "Approval spender");
    }
    if (setup) {
      const contract = setup.contract;
      add(setup.to, "Setup target");
      if (contract.kind === "permit2") {
        add(contract.token, "Approval token");
        add(contract.spender, "Approval spender");
      } else if (contract.kind === "executor") {
        add(contract.address, "Wallet executor");
        add(contract.interpreter, "Interpreter");
      } else add(contract.address, contract.label);
    }
    if (quote.sender) add(quote.sender, "Account");
    return entries;
  });
  const extraAccounts = $derived(
    quote.execution?.access_list?.entries.filter(
      ({ address }) => !contracts.has(address.toLowerCase())
    ) ?? []
  );
</script>

{#snippet addressLink(address: string)}
  {const link = $derived(addressExplorer(quote.chainId, address, explorer))}
  {#if link}
    <a
      class="mono"
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      title={`View on ${link.name}`}
    >
      {address}
    </a>
  {:else}
    <span class="mono">{address}</span>
  {/if}
{/snippet}

<strong>Route and contracts</strong>
{#each quote.route?.edges ?? [] as edge, index (index)}
  <span>
    {symbols.get(edge.source.toLowerCase()) || "Token"} → {symbols.get(edge.target.toLowerCase()) ||
      "Token"}
    {#if edge.address}
      · Pool {index + 1}{/if}
  </span>
{/each}
{#each contracts.values() as { address, labels } (address)}
  <span class="contract">
    <span>{labels.join(" · ")}</span>
    {#if isNativeToken(address)}<span>Native token</span>
    {:else}{@render addressLink(address)}{/if}
  </span>
{/each}
{#if extraAccounts.length}
  <details>
    <summary>Other access list addresses ({extraAccounts.length})</summary>
    {#each extraAccounts as entry (entry.address)}
      {@render addressLink(entry.address)}
    {/each}
  </details>
{/if}

<style>
  .contract,
  details {
    display: grid;
    gap: var(--control-gap);
  }
  .mono {
    display: block;
    font: 0.75rem/1.4 monospace;
    overflow-wrap: anywhere;
    color: var(--text);
  }
  a.mono {
    color: var(--accent);
  }
  summary {
    cursor: pointer;
    text-decoration: underline;
  }
</style>
