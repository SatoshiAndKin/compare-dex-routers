/**
 * Form store managing all quote comparison form state.
 * Uses Svelte 5 class-based runes pattern.
 */

import { conversionAmount, nativeConversion } from "../native-conversion.js";
import { configStore } from "./configStore.svelte.js";

export interface TokenInfo {
  address: string;
  symbol: string;
  decimals: number | null;
  name?: string;
  logoURI?: string;
  chainId?: number;
}

class FormStore {
  chainId = $state(1); // default to Ethereum
  fromToken = $state<TokenInfo | null>(null);
  toToken = $state<TokenInfo | null>(null);
  sellAmount = $state("");
  receiveAmount = $state("");
  mode = $state<"exactIn" | "exactOut">("exactIn");
  reserveAtoms = $state(false);
  slippageBps = $state(50); // default 50 bps (0.5%)
  isLoading = $state(false);

  get exactAmount(): string {
    return this.mode === "exactIn" ? this.sellAmount : this.receiveAmount;
  }

  get hasTradeInputs(): boolean {
    const amount = this.exactAmount;
    return (
      this.fromToken !== null &&
      this.toToken !== null &&
      /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(amount) &&
      /[1-9]/.test(amount)
    );
  }

  get nativeConversion() {
    return nativeConversion(
      configStore.nativeAssets[String(this.chainId)],
      this.fromToken?.address,
      this.toToken?.address
    );
  }

  get conversionAmount() {
    const conversion = this.nativeConversion;
    return conversion ? conversionAmount(this.exactAmount, conversion.asset.decimals) : null;
  }

  // Derived: is form ready to submit?
  get canSubmit(): boolean {
    return (
      typeof this.fromToken?.decimals === "number" &&
      typeof this.toToken?.decimals === "number" &&
      !this.isLoading &&
      this.hasTradeInputs
    );
  }
}

export const formStore = new FormStore();
