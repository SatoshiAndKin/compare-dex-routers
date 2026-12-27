<script lang="ts">
  import { keccak256 } from "viem";
  import { apiClient } from "../api.js";
  import { walletCode } from "../wallet-rpc.js";
  import { walletStore } from "../stores/walletStore.svelte.js";
  import { comparisonStore } from "../stores/comparisonStore.svelte.js";
  import { transactionStore } from "../stores/transactionStore.svelte.js";
  import type { operations } from "../../generated/api-types.js";

  type Account =
    operations["getFlashAccounts"]["responses"][200]["content"]["application/json"][number];
  let { refresh }: { refresh: string } = $props();
  let upgrade = $state<{ active: Account; target: Account } | null>(null);
  let checking = $state(false);
  let status = $state("");
  let ready = $state(false);
  let revision = 0;

  async function check(review: boolean) {
    const { provider, address, chainId } = walletStore;
    if (!provider || !address || chainId !== 1) return;
    const request = ++revision;
    checking = true;
    ready = false;
    status = "";
    try {
      const { data } = await apiClient.GET("/flashprofits/flash-accounts");
      const target = data?.[0];
      if (!target) throw new Error();
      const code = await walletCode(provider, address, 1);
      const active = data.find(
        ({ address }) => code.toLowerCase() === `0xef0100${address.slice(2).toLowerCase()}`
      );
      if (request !== revision) return;
      if (!active) {
        upgrade = null;
        return;
      }
      const runtime = await walletCode(provider, active.address, 1);
      if (request !== revision) return;
      if (runtime === "0x" || keccak256(runtime) !== active.codeHash) throw new Error();
      if (active.address === target.address) {
        upgrade = null;
        if (review) {
          comparisonStore.invalidate();
          status = `FlashAccount ${target.version} verified. Get a new quote before trading.`;
        }
        return;
      }
      upgrade = { active, target };
      if (!review) return;
      const next = await walletCode(provider, target.address, 1);
      if (request !== revision) return;
      if (next === "0x") {
        status = `FlashAccount ${target.version} is not deployed on Ethereum yet. You can keep trading with ${active.version}.`;
      } else if (keccak256(next) === target.codeHash) {
        ready = true;
      } else {
        status = "The upgrade contract failed verification.";
      }
    } catch {
      if (request === revision) {
        upgrade = null;
        if (review) status = "Could not verify the FlashAccount delegation.";
      }
    } finally {
      if (request === revision) checking = false;
    }
  }

  $effect(() => {
    const { address, chainId, provider } = walletStore;
    upgrade = null;
    ready = false;
    status = "";
    checking = false;
    if (address && provider && chainId === 1 && refresh !== "Refreshing contracts…")
      void check(false);
    return () => {
      revision++;
    };
  });
</script>

{#if upgrade}
  <div class="upgrade">
    <button type="button" disabled={checking || transactionStore.busy} onclick={() => check(true)}>
      {ready ? "Check delegation" : "Upgrade Flash Account"}
    </button>
    {#if ready}
      <p>
        Use your wallet’s Ethereum delegation settings to change FlashAccount {upgrade.active
          .version} to {upgrade.target.version}.
      </p>
      <code>{upgrade.target.address}</code>
      <p>Confirm the change in your wallet, then check the delegation here.</p>
    {/if}
  </div>
{/if}
{#if status}<p role="status">{status}</p>{/if}

<style>
  .upgrade,
  p {
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
  button {
    min-height: 44px;
    cursor: pointer;
  }
</style>
