<script lang="ts">
  import TokenLogo from "./TokenLogo.svelte";
  import { canonicalToken } from "../native.js";
  import { tokensStore } from "../stores/tokensStore.svelte.js";

  let {
    chainId,
    address,
    symbol,
    logoURI,
  }: {
    chainId: number;
    address: string;
    symbol: string;
    logoURI?: string;
  } = $props();

  const source = $derived(
    logoURI ??
      tokensStore
        .getForChain(chainId)
        .find(
          (token) =>
            canonicalToken(token.address).toLowerCase() === canonicalToken(address).toLowerCase()
        )?.logoURI
  );
</script>

<span class="token-symbol">
  <TokenLogo src={source} />
  <span class="symbol-text">{symbol}</span>
</span>

<style>
  .token-symbol {
    display: inline-flex;
    align-items: center;
    gap: 0.25em;
    max-width: 100%;
    vertical-align: baseline;
  }
  .symbol-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
