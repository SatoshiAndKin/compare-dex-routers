import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as config from "../config.js";
import { handleRequest } from "../server.js";
import { logger } from "../logger.js";

const TEST_PORT = 0; // Let OS assign a free port

function request(
  url: string
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      })
      .on("error", reject);
  });
}

describe("server integration", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.PORT = String(TEST_PORT);
    process.env.HOST = "127.0.0.1";
    process.env.ALCHEMY_API_KEY ??= "test-key";

    server = http.createServer((req, res) => {
      void handleRequest(req, res);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    delete process.env.DEFAULT_TOKENLISTS;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("GET /health returns 200 with status ok", async () => {
    const res = await request(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe("ok");
  });

  it("GET /health returns JSON content-type", async () => {
    const res = await request(`${baseUrl}/health`);
    expect(res.headers["content-type"]).toContain("application/json");
  });

  // API-only server: GET / returns 404 (no HTML serving)
  it("GET / returns 404 (no HTML serving in API-only mode)", async () => {
    const res = await request(`${baseUrl}/`);
    expect(res.status).toBe(404);
  });

  // GET /config endpoint tests
  it("GET /config returns 200", async () => {
    const res = await request(`${baseUrl}/config`);
    expect(res.status).toBe(200);
  });

  it("GET /config returns application/json content-type", async () => {
    const res = await request(`${baseUrl}/config`);
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("GET /config has CORS header", async () => {
    const res = await request(`${baseUrl}/config`);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });

  it.each([
    [undefined, 50],
    ["0", 0],
    ["75", 75],
    ["10000", 10000],
    ["10001", 50],
    ["-1", 50],
    ["0.5", 50],
    ["", 50],
  ])("GET /config uses the DeFiLlama threshold for %s", async (value, expected) => {
    vi.stubEnv("DEFILLAMA_WARNING_BPS", value);
    try {
      const res = await request(`${baseUrl}/config`);
      expect(JSON.parse(res.body).defillamaWarningBps).toBe(expected);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("GET /config returns defaultTokens object", async () => {
    const res = await request(`${baseUrl}/config`);
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.defaultTokens).toBeDefined();
    expect(typeof body.defaultTokens).toBe("object");
  });

  it("GET /config defaultTokens contains chainId 1 (Ethereum)", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    expect(body.defaultTokens["1"]).toBeDefined();
    expect(body.defaultTokens["1"].from).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(body.defaultTokens["1"].to).toMatch(/^0x[a-fA-F0-9]{40}$/);
  });

  it("GET /config defaultTokens contains chainId 8453 (Base)", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    expect(body.defaultTokens["8453"]).toBeDefined();
    expect(body.defaultTokens["8453"].from).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(body.defaultTokens["8453"].to).toMatch(/^0x[a-fA-F0-9]{40}$/);
  });

  it("GET /config defaultTokens has all 7 supported chains", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    const chainIds = Object.keys(body.defaultTokens).map(Number);
    expect(chainIds).toEqual(expect.arrayContaining([1, 8453, 42161, 10, 137, 56, 43114]));
    expect(chainIds).toHaveLength(7);
  });

  it("GET /config returns walletConnectProjectId field", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    expect("walletConnectProjectId" in body).toBe(true);
    expect(typeof body.walletConnectProjectId).toBe("string");
  });

  it("GET /config defaultTokens addresses are never truncated (full 42-char hex)", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    for (const entry of Object.values(body.defaultTokens) as Array<{
      from: string;
      to: string;
    }>) {
      expect(entry.from).toMatch(/^0x[a-fA-F0-9]{40}$/);
      expect(entry.to).toMatch(/^0x[a-fA-F0-9]{40}$/);
      // Verify not truncated (no ellipsis patterns)
      expect(entry.from).not.toContain("...");
      expect(entry.to).not.toContain("...");
    }
  });

  it("GET /config does not expose secrets or API keys", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = res.body;
    expect(body).not.toContain("ALCHEMY");
    expect(body).not.toContain("alchemy");
    expect(body).not.toContain("apiKey");
  });

  it("GET /config returns non-empty defaultTokens for each supported chain", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    for (const [, entry] of Object.entries(
      body.defaultTokens as Record<string, { from: string; to: string }>
    )) {
      expect(entry.from).toBeTruthy();
      expect(entry.to).toBeTruthy();
    }
  });

  it("GET /config has CORS Access-Control-Allow-Methods header", async () => {
    const res = await request(`${baseUrl}/config`);
    expect(res.headers["access-control-allow-methods"]).toContain("GET");
  });

  it("GET /static/ returns 404 (static files not served by API)", async () => {
    const res = await request(`${baseUrl}/static/client.js`);
    expect(res.status).toBe(404);
  });

  it("GET /chains returns 200", async () => {
    const res = await request(`${baseUrl}/chains`);
    expect(res.status).toBe(200);
  });

  it("GET /unknown returns 404", async () => {
    const res = await request(`${baseUrl}/unknown`);
    expect(res.status).toBe(404);
  });

  it("serves usable Flashprofits graph tokens and retains them during a failed refresh", async () => {
    const upstream = "https://flashprofits.example/api/v1/tokenlist.json";
    const token = {
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      chainId: 1,
      symbol: "USDC",
      decimals: 6,
    };
    vi.stubEnv("FLASHPROFITS_BASE_URL", new URL(upstream).origin);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const upstreamDeadline = vi.spyOn(AbortSignal, "timeout");
    const fetchUpstream = vi.fn().mockImplementation(async () => Response.json([]));
    vi.stubGlobal("fetch", fetchUpstream);
    const route = baseUrl + "/allowed-tokenlist.json";
    try {
      const cold = await request(route);
      expect(cold.status).toBe(503);
      expect(JSON.parse(cold.body).code).toBe("TOKENLIST_UNAVAILABLE");

      now.mockReturnValue(61_001);
      fetchUpstream.mockImplementationOnce(async () =>
        Response.json([
          token,
          { ...token, address: token.address.toLowerCase() },
          { ...token, address: "0x0000000000000000000000000000000000000000", symbol: "ETH" },
          { ...token, address: "0x1111111111111111111111111111111111111111", decimals: null },
          { ...token, address: "0x2222222222222222222222222222222222222222", symbol: null },
        ])
      );
      const [first, second] = await Promise.all([request(route), request(route)]);
      expect(first.status).toBe(200);
      expect(upstreamDeadline).toHaveBeenCalledWith(12_000);
      const expectedTokens = [{ ...token, address: token.address.toLowerCase(), name: "USDC" }];
      expect(JSON.parse(first.body)).toEqual({
        name: "Flashprofits allowed token list",
        tokens: expectedTokens,
      });
      expect(second.body).toBe(first.body);
      expect(fetchUpstream).toHaveBeenCalledTimes(2);
      expect(fetchUpstream.mock.calls.map(([url]) => String(url))).toEqual([upstream, upstream]);

      now.mockReturnValue(121_002);
      const stale = await request(route);
      expect(JSON.parse(stale.body)).toMatchObject({
        tokens: expectedTokens,
        error: "Showing last valid list.",
      });
    } finally {
      now.mockRestore();
      upstreamDeadline.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("republishes the Flashprofits list, filters token choices, and explains blocked addresses", async () => {
    const address = "0xce3f08e664693ca792cace4af1364d5e220827b2";
    const token = { chainId: 1, address, name: "Old Saitama", symbol: "SAITAMA", decimals: 9 };
    const blockSourceUrl = "https://example.org/official/long-saitama-migration-notice";
    const extensions = {
      blockSource: "Flashprofits",
      blockReason: "The old contract migrated.",
      blockSourceUrl: { "0": blockSourceUrl.slice(0, 42), "1": blockSourceUrl.slice(42) },
    };
    const block = { address, chainId: 1, ...extensions, blockSourceUrl };
    const list = {
      name: "Flashprofits Blocked",
      timestamp: "2026-11-15T00:00:00Z",
      version: { major: 1, minor: 0, patch: 0 },
      tokens: [{ ...token, extensions }],
    };
    const dir = await mkdtemp(join(tmpdir(), "blocked-tokenlist-"));
    const tokenlistPath = join(dir, "tokenlist.json");
    const otherChain = { ...token, chainId: 8453 };
    await writeFile(tokenlistPath, JSON.stringify({ tokens: [token, otherChain] }));
    vi.stubEnv("DEFAULT_TOKENLISTS", tokenlistPath);
    vi.stubEnv(
      "FLASHPROFITS_TOKENLIST_URL",
      "https://flashprofits.example/api/v1/blocked-tokenlist.json"
    );
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const fetchUpstream = vi.fn().mockImplementation(async () => Response.json(list));
    vi.stubGlobal("fetch", fetchUpstream);

    try {
      const [published, choices, blocked] = await Promise.all([
        request(baseUrl + "/blocked-tokenlist.json"),
        request(baseUrl + "/tokenlist"),
        request(baseUrl + "/token-metadata?chainId=1&address=0x" + address.slice(2).toUpperCase()),
      ]);
      expect(published.status).toBe(200);
      expect(JSON.parse(published.body)).toEqual(list);
      expect(published.headers["access-control-allow-origin"]).toBe("*");
      expect(JSON.parse(choices.body)).toMatchObject({
        tokens: [otherChain],
        tokenlists: [{ tokens: [otherChain] }],
      });
      const choicesWithoutFilter = await request(baseUrl + "/tokenlist?tokenSafetyFilter=false");
      expect(JSON.parse(choicesWithoutFilter.body).tokens).toEqual([token, otherChain]);
      expect(blocked.status).toBe(403);
      expect(JSON.parse(blocked.body)).toMatchObject({
        code: "TOKEN_BLOCKED",
        error: "Token blocked by Flashprofits. The old contract migrated.",
        block,
      });
      const safe = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
      for (const [from, to] of [
        [address, safe],
        [safe, address],
      ] as const) {
        const query = new URLSearchParams({ chainId: "1", from, to, amount: "1" });
        const rejected = await request(baseUrl + "/quote?" + query.toString());
        expect(rejected.status).toBe(403);
        expect(JSON.parse(rejected.body).block).toEqual(block);
      }
      expect(fetchUpstream).toHaveBeenCalledTimes(1);

      now.mockReturnValue(61_001);
      fetchUpstream.mockImplementationOnce(
        async () => new Response("private-upstream-body", { status: 404 })
      );
      const stale = await request(baseUrl + "/blocked-tokenlist.json");
      expect(JSON.parse(stale.body)).toEqual(list);
      expect(warn).toHaveBeenCalledWith(
        { reason: "http_status", upstreamStatus: 404, snapshotAgeMs: 60_001 },
        "Flashprofits blocked token list refresh failed"
      );

      now.mockReturnValue(121_002);
      fetchUpstream.mockImplementationOnce(async () => Response.json({ tokens: [] }));
      const invalid = await request(baseUrl + "/blocked-tokenlist.json");
      expect(JSON.parse(invalid.body)).toEqual(list);
      expect(warn).toHaveBeenCalledWith(
        { reason: "invalid_blocklist", snapshotAgeMs: 120_002 },
        "Flashprofits blocked token list refresh failed"
      );

      now.mockReturnValue(181_003);
      const replacement = {
        ...list,
        version: { major: 2, minor: 0, patch: 0 },
        tokens: [{ ...otherChain, extensions }],
      };
      fetchUpstream.mockImplementationOnce(async () => Response.json(replacement));
      const refreshed = await request(baseUrl + "/tokenlist");
      expect(JSON.parse(refreshed.body).tokens).toEqual([token]);
    } finally {
      warn.mockRestore();
      now.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("GET /tokenlist returns 200 with JSON body", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tokenlist-200-"));
    const tokenlistPath = join(dir, "tokenlist.json");
    const fixture = {
      tokens: [
        {
          chainId: 1,
          address: "0x0000000000000000000000000000000000000001",
          name: "Test Token",
          symbol: "TST",
          decimals: 18,
          logoURI: "https://example.com/tst.png",
        },
      ],
    };
    await writeFile(tokenlistPath, JSON.stringify(fixture), "utf8");
    process.env.DEFAULT_TOKENLISTS = tokenlistPath;
    try {
      const res = await request(`${baseUrl}/tokenlist`);
      expect(res.status).toBe(200);
      const body = JSON.parse(res.body);
      expect(Array.isArray(body.tokens)).toBe(true);
      expect(body.tokens.length).toBeGreaterThan(0);
    } finally {
      delete process.env.DEFAULT_TOKENLISTS;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("GET /tokenlist returns application/json content-type", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tokenlist-ct-"));
    const tokenlistPath = join(dir, "tokenlist.json");
    await writeFile(
      tokenlistPath,
      JSON.stringify({
        tokens: [
          {
            chainId: 1,
            address: "0x0000000000000000000000000000000000000001",
            name: "T",
            symbol: "T",
            decimals: 18,
            logoURI: "",
          },
        ],
      }),
      "utf8"
    );
    process.env.DEFAULT_TOKENLISTS = tokenlistPath;
    try {
      const res = await request(`${baseUrl}/tokenlist`);
      expect(res.headers["content-type"]).toContain("application/json");
    } finally {
      delete process.env.DEFAULT_TOKENLISTS;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("GET /tokenlist response has token objects with expected fields", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tokenlist-fields-"));
    const tokenlistPath = join(dir, "tokenlist.json");
    const fixture = {
      tokens: [
        {
          chainId: 1,
          address: "0x0000000000000000000000000000000000000001",
          name: "Test Token",
          symbol: "TST",
          decimals: 18,
          logoURI: "https://example.com/tst.png",
        },
      ],
    };
    await writeFile(tokenlistPath, JSON.stringify(fixture), "utf8");
    process.env.DEFAULT_TOKENLISTS = tokenlistPath;
    try {
      const res = await request(`${baseUrl}/tokenlist`);
      const body = JSON.parse(res.body);
      const token = body.tokens[0];

      expect(token).toMatchObject({
        chainId: expect.any(Number),
        address: expect.any(String),
        name: expect.any(String),
        symbol: expect.any(String),
        decimals: expect.any(Number),
        logoURI: expect.any(String),
      });
    } finally {
      delete process.env.DEFAULT_TOKENLISTS;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("GET /tokenlist reloads changed file contents without a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tokenlist-cache-"));
    const tokenlistPath = join(dir, "tokenlist.json");

    const initial = {
      tokens: [
        {
          chainId: 1,
          address: "0x0000000000000000000000000000000000000001",
          name: "Initial Token",
          symbol: "INIT",
          decimals: 18,
          logoURI: "https://example.com/init.png",
        },
      ],
    };

    const updated = {
      tokens: [
        {
          chainId: 1,
          address: "0x0000000000000000000000000000000000000002",
          name: "Updated Token",
          symbol: "UPD",
          decimals: 18,
          logoURI: "https://example.com/upd.png",
        },
      ],
    };

    try {
      await writeFile(tokenlistPath, JSON.stringify(initial), "utf8");
      process.env.DEFAULT_TOKENLISTS = tokenlistPath;

      const firstResponse = await request(`${baseUrl}/tokenlist`);
      expect(firstResponse.status).toBe(200);
      expect(JSON.parse(firstResponse.body).tokens[0].name).toBe("Initial Token");

      await writeFile(tokenlistPath, JSON.stringify(updated), "utf8");

      const secondResponse = await request(`${baseUrl}/tokenlist`);
      expect(secondResponse.status).toBe(200);
      expect(JSON.parse(secondResponse.body).tokens[0].name).toBe("Updated Token");
    } finally {
      delete process.env.DEFAULT_TOKENLISTS;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("GET /tokenlist reports a missing source and retains its list identity", async () => {
    process.env.DEFAULT_TOKENLISTS = join(tmpdir(), `missing-tokenlist-${Date.now()}.json`);

    try {
      const res = await request(`${baseUrl}/tokenlist`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("application/json");
      const body = JSON.parse(res.body);
      expect(body.tokenlists).toEqual([
        {
          name: expect.stringMatching(/^missing-tokenlist-/),
          tokens: [],
          error: "Cannot load token list.",
        },
      ]);
      expect(body.tokens).toEqual([]);
    } finally {
      delete process.env.DEFAULT_TOKENLISTS;
    }
  });

  // /config endpoint - additional validation
  it("GET /config only returns expected top-level keys", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    const keys = Object.keys(body);
    expect(keys).toContain("defaultTokens");
    expect(keys).toContain("walletConnectProjectId");
  });

  it("GET /config walletConnectProjectId is empty string when env var not set", async () => {
    const saved = process.env.WALLETCONNECT_PROJECT_ID;
    delete process.env.WALLETCONNECT_PROJECT_ID;
    try {
      const res = await request(`${baseUrl}/config`);
      const body = JSON.parse(res.body);
      expect(body.walletConnectProjectId).toBe("");
    } finally {
      if (saved !== undefined) process.env.WALLETCONNECT_PROJECT_ID = saved;
    }
  });

  it("GET /config defaultTokens has from != to for each chain", async () => {
    const res = await request(`${baseUrl}/config`);
    const body = JSON.parse(res.body);
    for (const [, entry] of Object.entries(
      body.defaultTokens as Record<string, { from: string; to: string }>
    )) {
      expect(entry.from.toLowerCase()).not.toBe(entry.to.toLowerCase());
    }
  });

  it("GET /chains returns JSON content-type", async () => {
    const res = await request(`${baseUrl}/chains`);
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("GET /chains returns all supported chain IDs", async () => {
    const res = await request(`${baseUrl}/chains`);
    const body = JSON.parse(res.body);
    const chainIds = Object.keys(body).map(Number);
    expect(chainIds).toEqual(expect.arrayContaining([1, 8453, 42161, 10, 137, 56, 43114]));
  });

  // VAL-TL-003: Multiple default tokenlists via DEFAULT_TOKENLISTS env var
  describe("GET /tokenlist with multiple defaults", () => {
    it("returns tokenlists array with one entry per default tokenlist", async () => {
      const dir1 = await mkdtemp(join(tmpdir(), "tokenlist-multi-1-"));
      const dir2 = await mkdtemp(join(tmpdir(), "tokenlist-multi-2-"));
      const path1 = join(dir1, "list1.json");
      const path2 = join(dir2, "list2.json");

      const list1 = {
        name: "First List",
        tokens: [
          {
            chainId: 1,
            address: "0x0000000000000000000000000000000000000001",
            name: "Token One",
            symbol: "ONE",
            decimals: 18,
          },
        ],
      };
      const list2 = {
        name: "Second List",
        tokens: [
          {
            chainId: 1,
            address: "0x0000000000000000000000000000000000000002",
            name: "Token Two",
            symbol: "TWO",
            decimals: 18,
          },
        ],
      };

      await writeFile(path1, JSON.stringify(list1), "utf8");
      await writeFile(path2, JSON.stringify(list2), "utf8");
      process.env.DEFAULT_TOKENLISTS = `${path1},${path2}`;

      try {
        const res = await request(`${baseUrl}/tokenlist`);
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body);

        // Should have tokenlists array with 2 entries
        expect(Array.isArray(body.tokenlists)).toBe(true);
        expect(body.tokenlists.length).toBe(2);

        // Each entry should have name and tokens
        expect(body.tokenlists[0].name).toBe("First List");
        expect(body.tokenlists[0].tokens.length).toBe(1);
        expect(body.tokenlists[1].name).toBe("Second List");
        expect(body.tokenlists[1].tokens.length).toBe(1);

        // Merged tokens array should have both
        expect(body.tokens.length).toBe(2);
      } finally {
        delete process.env.DEFAULT_TOKENLISTS;
        await rm(dir1, { recursive: true, force: true });
        await rm(dir2, { recursive: true, force: true });
      }
    });

    it("returns tokenlists array for single default tokenlist", async () => {
      const dir = await mkdtemp(join(tmpdir(), "tokenlist-single-"));
      const tokenlistPath = join(dir, "tokenlist.json");
      const fixture = {
        name: "Single List",
        tokens: [
          {
            chainId: 1,
            address: "0x0000000000000000000000000000000000000001",
            name: "Test Token",
            symbol: "TST",
            decimals: 18,
          },
        ],
      };
      await writeFile(tokenlistPath, JSON.stringify(fixture), "utf8");
      process.env.DEFAULT_TOKENLISTS = tokenlistPath;

      try {
        const res = await request(`${baseUrl}/tokenlist`);
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body);

        // Should have tokenlists array with 1 entry
        expect(Array.isArray(body.tokenlists)).toBe(true);
        expect(body.tokenlists.length).toBe(1);
        expect(body.tokenlists[0].name).toBe("Single List");
        expect(body.tokenlists[0].tokens.length).toBe(1);
      } finally {
        delete process.env.DEFAULT_TOKENLISTS;
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("merges tokens from all default tokenlists into flat tokens array", async () => {
      const dir1 = await mkdtemp(join(tmpdir(), "tokenlist-merge-1-"));
      const dir2 = await mkdtemp(join(tmpdir(), "tokenlist-merge-2-"));
      const path1 = join(dir1, "list1.json");
      const path2 = join(dir2, "list2.json");

      const list1 = {
        name: "List A",
        tokens: [
          {
            chainId: 1,
            address: "0x0000000000000000000000000000000000000001",
            name: "A",
            symbol: "A",
            decimals: 18,
          },
        ],
      };
      const list2 = {
        name: "List B",
        tokens: [
          {
            chainId: 1,
            address: "0x0000000000000000000000000000000000000002",
            name: "B",
            symbol: "B",
            decimals: 18,
          },
        ],
      };

      await writeFile(path1, JSON.stringify(list1), "utf8");
      await writeFile(path2, JSON.stringify(list2), "utf8");
      process.env.DEFAULT_TOKENLISTS = `${path1},${path2}`;

      try {
        const res = await request(`${baseUrl}/tokenlist`);
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body);

        // Merged tokens array should have both tokens
        expect(body.tokens.length).toBe(2);
        const symbols = body.tokens.map((t: { symbol: string }) => t.symbol);
        expect(symbols).toContain("A");
        expect(symbols).toContain("B");
      } finally {
        delete process.env.DEFAULT_TOKENLISTS;
        await rm(dir1, { recursive: true, force: true });
        await rm(dir2, { recursive: true, force: true });
      }
    });
  });

  // Token metadata endpoint tests
  describe("GET /token-metadata", () => {
    it("returns 400 when chainId parameter is missing", async () => {
      const res = await request(
        `${baseUrl}/token-metadata?address=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`
      );
      expect(res.status).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.error).toContain("Missing or invalid chainId");
    });

    it("returns 400 when address parameter is missing", async () => {
      const res = await request(`${baseUrl}/token-metadata?chainId=1`);
      expect(res.status).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.error).toContain("Missing or invalid address");
    });

    it("returns 400 for unsupported chainId", async () => {
      const res = await request(
        `${baseUrl}/token-metadata?chainId=999&address=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`
      );
      expect(res.status).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.error).toContain("Unsupported chain");
    });

    it("returns 400 for invalid address format", async () => {
      const res = await request(`${baseUrl}/token-metadata?chainId=1&address=not-an-address`);
      expect(res.status).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.error).toContain("Invalid address format");
    });

    it("returns 400 for address with wrong length", async () => {
      const res = await request(`${baseUrl}/token-metadata?chainId=1&address=0x1234`);
      expect(res.status).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.error).toContain("Invalid address format");
    });

    it("returns application/json content-type", async () => {
      vi.spyOn(config, "getTokenDecimals").mockResolvedValue(6);
      vi.spyOn(config, "getTokenSymbol").mockResolvedValue("USDC");
      vi.spyOn(config, "getTokenName").mockResolvedValue("USD Coin");
      const res = await request(
        `${baseUrl}/token-metadata?chainId=1&address=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`
      );
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ name: "USD Coin", symbol: "USDC", decimals: 6 });
      expect(res.headers["content-type"]).toContain("application/json");
      vi.restoreAllMocks();
    });
  });

  // /config endpoint - CORS tests
  describe("/config CORS behavior", () => {
    it("GET /config has Access-Control-Allow-Origin: *", async () => {
      const res = await request(`${baseUrl}/config`);
      expect(res.headers["access-control-allow-origin"]).toBe("*");
    });

    it("GET /health also has CORS headers", async () => {
      const res = await request(`${baseUrl}/health`);
      expect(res.headers["access-control-allow-origin"]).toBe("*");
    });

    it("GET /chains also has CORS headers", async () => {
      const res = await request(`${baseUrl}/chains`);
      expect(res.headers["access-control-allow-origin"]).toBe("*");
    });
  });

  // /config returns stable structure across requests
  describe("GET /config stability", () => {
    it("returns consistent data across multiple requests", async () => {
      const res1 = await request(`${baseUrl}/config`);
      const res2 = await request(`${baseUrl}/config`);
      expect(res1.body).toBe(res2.body);
    });

    it("defaultTokens never contains truncated addresses", async () => {
      const res = await request(`${baseUrl}/config`);
      const body = JSON.parse(res.body);
      // No address should be shorter than 42 chars (0x + 40 hex chars)
      for (const entry of Object.values(body.defaultTokens) as Array<{
        from: string;
        to: string;
      }>) {
        expect(entry.from.length).toBe(42);
        expect(entry.to.length).toBe(42);
      }
    });
  });

  // Additional API endpoint smoke tests
  it("GET /analytics returns 200 with JSON", async () => {
    const res = await request(`${baseUrl}/analytics`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("GET /errors returns 200 with JSON", async () => {
    const res = await request(`${baseUrl}/errors`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("GET /config returns both defaultTokens and walletConnectProjectId (API config contract)", async () => {
    const res = await request(`${baseUrl}/config`);
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.defaultTokens).toBeDefined();
    expect(body.walletConnectProjectId).toBeDefined();
  });
});
