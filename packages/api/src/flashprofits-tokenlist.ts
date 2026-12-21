import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAddress, zeroAddress } from "viem";
import { z } from "zod";
import { logger } from "./logger.js";
import { fetchFlashprofitsTokenlist } from "./tokenlists.js";

const REFRESH_INTERVAL_MS = 60_000;
// Allow the Flashprofits ten-second request budget plus transport overhead.
const UPSTREAM_TIMEOUT_MS = 12_000;

const GraphTokenSchema = z.object({
  chainId: z.number().int().positive(),
  address: z.string().refine((address) => isAddress(address, { strict: false })),
  symbol: z.string().trim().min(1),
  decimals: z.number().int().min(0).max(255),
});

type Token = z.infer<typeof GraphTokenSchema> & { name: string };
type Snapshot = { name: string; tokens: Token[]; error?: string };

function parseTokens(payload: unknown): Token[] {
  const entries = z.array(z.unknown()).parse(payload);
  const unique = new Map<string, Token>();
  for (const entry of entries) {
    const { data } = GraphTokenSchema.safeParse(entry);
    // CDR provides native assets separately.
    if (!data || data.address === zeroAddress) continue;
    unique.set(data.chainId + ":" + data.address.toLowerCase(), { ...data, name: data.symbol });
  }
  if (!unique.size) throw new Error("Flashprofits token list has no usable assets");
  return [...unique.values()];
}

class FlashprofitsTokenlist {
  private tokens: Token[] | undefined;
  private pending: Promise<Snapshot | undefined> | undefined;
  private readonly restored: Promise<void>;
  private saved: string | undefined;
  private nextRefresh = 0;
  private stale = false;

  constructor(
    private readonly url: URL,
    private readonly cachePath: string | undefined
  ) {
    this.restored = this.restore();
  }

  async load() {
    await this.restored;
    if (!this.pending && Date.now() >= this.nextRefresh) {
      this.pending = this.refresh().finally(() => {
        this.nextRefresh = Date.now() + REFRESH_INTERVAL_MS;
        this.pending = undefined;
      });
    }
    // On restart during an outage, serve the saved list without waiting on the upstream timeout.
    return (this.stale && this.result()) || this.pending || this.result();
  }

  private result(): Snapshot | undefined {
    if (!this.tokens) return undefined;
    return {
      name: "Flashprofits allowed token list",
      tokens: this.tokens,
      ...(this.stale ? { error: "Showing last valid list." } : {}),
    };
  }

  private async restore() {
    if (!this.cachePath) return;
    try {
      const saved = await readFile(this.cachePath, "utf8");
      this.tokens = parseTokens(JSON.parse(saved));
      this.saved = saved;
      this.stale = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logger.warn("Flashprofits allowed token list cache read failed");
      }
    }
  }

  private async save(tokens: Token[]) {
    if (!this.cachePath) return;
    const saved = JSON.stringify(tokens);
    if (saved === this.saved) return;
    const temporary = this.cachePath + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, saved, { flag: "wx", mode: 0o600, flush: true });
      await rename(temporary, this.cachePath);
      this.saved = saved;
    } catch {
      logger.warn("Flashprofits allowed token list cache write failed");
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  private async refresh() {
    try {
      const response = await fetchFlashprofitsTokenlist(this.url, UPSTREAM_TIMEOUT_MS);
      const source = response.headers.get("x-flashprofits-tokenlist-source");
      const tokens = parseTokens(await response.json());
      this.stale = source === "snapshot" || source === "configured";
      if (source !== "configured") {
        this.tokens = tokens;
        await this.save(tokens);
      } else {
        this.tokens ??= tokens;
      }
    } catch {
      this.stale = true;
      logger.warn("Flashprofits allowed token list refresh failed");
    }
    return this.result();
  }
}

let upstream: { url: string; cachePath?: string; list: FlashprofitsTokenlist } | undefined;

export async function loadFlashprofitsTokenlist() {
  const override = process.env.FLASHPROFITS_ALLOWED_TOKENLIST_URL?.trim();
  const base = process.env.FLASHPROFITS_BASE_URL?.trim();
  const url = override ? URL.parse(override) : base && URL.parse("/api/v1/tokenlist.json", base);
  if (!url) return undefined;
  const cachePath = process.env.FLASHPROFITS_ALLOWED_TOKENLIST_CACHE?.trim() || undefined;
  if (upstream?.url !== url.href || upstream.cachePath !== cachePath) {
    upstream = { url: url.href, cachePath, list: new FlashprofitsTokenlist(url, cachePath) };
  }
  return upstream.list.load();
}
