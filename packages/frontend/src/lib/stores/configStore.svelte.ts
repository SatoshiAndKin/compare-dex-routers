/**
 * Config store — fetches server configuration from /api/config and /api/chains.
 * Provides trade defaults, wallet configuration, and supported chains.
 */

import type { components } from "../../generated/api-types.js";

export interface NativeAsset {
  chainId: number;
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  wrapped: string;
}

export interface ChainInfo {
  id: number;
  name: string;
}

class ConfigStore {
  walletConnectProjectId = $state("");
  defillamaWarningBps = $state(50);
  supportedChains = $state<ChainInfo[]>([]);
  nativeAssets = $state<Record<string, NativeAsset>>({});
  defaultTokens = $state<Record<string, { from: string; to: string }>>({});

  async init(): Promise<void> {
    await Promise.all([this._fetchConfig(), this._fetchChains()]);
  }

  private async _fetchConfig(): Promise<void> {
    try {
      const response = await fetch("/api/config");
      if (!response.ok) return;
      const data = (await response.json()) as Partial<components["schemas"]["Config"]>;
      this.walletConnectProjectId = data.walletConnectProjectId ?? "";
      const bps = data.defillamaWarningBps;
      if (typeof bps === "number" && Number.isInteger(bps) && bps >= 0 && bps <= 10_000)
        this.defillamaWarningBps = bps;
      this.nativeAssets = data.nativeAssets ?? {};
      this.defaultTokens = data.defaultTokens ?? {};
    } catch {
      // Silently fail
    }
  }

  private async _fetchChains(): Promise<void> {
    try {
      const response = await fetch("/api/chains");
      if (!response.ok) return;
      const data = (await response.json()) as Record<string, { name: string }>;
      this.supportedChains = Object.entries(data).map(([id, info]) => ({
        id: Number(id),
        name: info.name,
      }));
    } catch {
      // Silently fail — will use hardcoded fallback in ChainSelector
    }
  }
}

export const configStore = new ConfigStore();
