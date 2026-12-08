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
  mode = $state<"exactIn" | "targetOut">("exactIn");
  slippageBps = $state(50); // default 50 bps (0.5%)
  isLoading = $state(false);

  get nativeConversion() {
    return nativeConversion(
      configStore.nativeAssets[String(this.chainId)],
      this.fromToken?.address,
      this.toToken?.address
    );
  }

  get conversionAmount() {
    const conversion = this.nativeConversion;
    return conversion
      ? conversionAmount(
          this.mode === "exactIn" ? this.sellAmount : this.receiveAmount,
          conversion.asset.decimals
        )
      : null;
  }

  // Derived: is form ready to submit?
  get canSubmit(): boolean {
    return (
      this.fromToken !== null &&
      this.toToken !== null &&
      this.fromToken.decimals !== null &&
      this.toToken.decimals !== null &&
      !this.isLoading &&
      (this.sellAmount !== "" || this.receiveAmount !== "")
    );
  }
}

export const formStore = new FormStore();
