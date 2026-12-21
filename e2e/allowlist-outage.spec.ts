import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const address = "0xf939E0A03FB07F59A73314E73794Be0E57ac1b4E";
const token = { address, chainId: 1, symbol: "crvUSD", decimals: 18 };

async function startApi(upstream: string, cache: string) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { createApiServer } from "./src/server.ts";
       const app = createApiServer();
       app.server.listen(0, "127.0.0.1", () => process.send(app.server.address().port));
       process.on("disconnect", async () => {
         await app.shutdown();
         process.exit(0);
       });`,
    ],
    {
      cwd: "packages/api",
      env: {
        ...process.env,
        FLASHPROFITS_BASE_URL: upstream,
        FLASHPROFITS_ALLOWED_TOKENLIST_CACHE: cache,
        CURVE_ENABLED: "false",
      },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    }
  );
  const exited = once(child, "exit");
  let port: number;
  try {
    const [message] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(60_000) }),
      exited.then(([code]) => {
        throw new Error(`CDR API exited before startup (${code})`);
      }),
    ]);
    if (typeof message !== "number") throw new Error("CDR API did not report its port");
    port = message;
  } catch (error) {
    child.kill("SIGKILL");
    await exited.catch(() => {});
    throw new Error("Could not start the CDR API fixture", { cause: error });
  }
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      child.disconnect();
      await exited;
    },
  };
}

test("offers crvUSD on a fresh open after CDR restarts with Flashprofits down", async ({
  page,
  request,
}) => {
  // Two cold API starts can each take over 30 seconds on a shared CI runner.
  test.setTimeout(150_000);
  const directory = await mkdtemp(join(tmpdir(), "cdr-allowlist-"));
  const cache = join(directory, "allowlist.json");
  const flashprofits = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify([token]));
  });
  try {
    flashprofits.listen(0, "127.0.0.1");
    await once(flashprofits, "listening");
    const listener = flashprofits.address();
    if (!listener || typeof listener === "string") throw new Error("Missing Flashprofits port");
    const upstream = `http://127.0.0.1:${listener.port}`;
    const warm = await startApi(upstream, cache);
    try {
      const response = await request.get(warm.url + "/allowed-tokenlist.json");
      expect(response.ok()).toBe(true);
      expect((await response.json()).tokens).toContainEqual({ ...token, name: "crvUSD" });
    } finally {
      await warm.close();
    }

    flashprofits.close();
    await once(flashprofits, "close");

    const restarted = await startApi(upstream, cache);
    try {
      await page.route("**/api/allowed-tokenlist.json", async (route) => {
        await route.fulfill({
          response: await request.get(restarted.url + "/allowed-tokenlist.json"),
        });
      });
      const list = page.waitForResponse((response) =>
        response.url().endsWith("/api/allowed-tokenlist.json")
      );
      await page.goto("/");
      const response = await list;
      expect(response.ok()).toBe(true);
      expect((await response.json()).error).toBe("Showing last valid list.");
      await page.getByRole("combobox", { name: "From token", exact: true }).fill("crvUSD");
      await expect(page.getByRole("option").filter({ hasText: address })).toBeVisible();
    } finally {
      await restarted.close();
    }
  } finally {
    if (flashprofits.listening) flashprofits.close();
    await rm(directory, { recursive: true, force: true });
  }
});
