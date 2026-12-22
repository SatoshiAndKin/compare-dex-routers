import { test, expect } from "@playwright/test";
import { toHex, zeroAddress } from "viem";
import { mainnet } from "viem/chains";
import { NATIVE_TOKEN } from "../packages/frontend/src/lib/native.js";
import { expectAccordion, expectJoinedContent } from "./accordion.js";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";
import { deferred, FROM, TO, SENDER } from "../packages/frontend/src/__tests__/quote-fixture.js";

const watched = "0x1234567890123456789012345678901234567890";
const replacement = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const wrapped = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

test("watches a full address without using it as a quote sender or wallet", async ({ page }) => {
  await fixture(page);
  const releaseBalances = deferred<undefined>();
  const reads: { token: string; owner: string }[] = [];
  const senders: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/quote") senders.push(url.searchParams.get("sender"));
  });
  await page.route(mainnet.rpcUrls.default.http[0], async (route) => {
    const { id, method, params } = route.request().postDataJSON();
    if (method !== "eth_call" || !params[0].data.startsWith("0x70a08231")) return route.fallback();
    const token = params[0].to.toLowerCase();
    const owner = `0x${params[0].data.slice(-40)}`;
    reads.push({ token, owner });
    if (owner === watched) await releaseBalances.promise;
    if (owner === replacement && token === TO.toLowerCase()) {
      return route.fulfill({
        json: { jsonrpc: "2.0", id, error: { code: -32000, message: "Unavailable" } },
      });
    }
    const raw = token === FROM.toLowerCase() ? (owner === watched ? 12_500_000n : 3_000_000n) : 0n;
    return route.fulfill({ json: { jsonrpc: "2.0", id, result: toHex(raw, { size: 32 }) } });
  });
  await installWallet(page, 1, SENDER, async (method) => {
    if (method === "eth_call") return toHex(55_000_000n, { size: 32 });
    throw new Error(`Unexpected wallet request: ${method}`);
  });

  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=1`);
  const connect = page.getByRole("button", { name: "Connect wallet", exact: true }).first();
  const dialog = page.getByRole("dialog", { name: "Select wallet provider" });
  const watch = dialog.getByRole("button", { name: "Watch an address", exact: true });
  const manage = dialog.getByRole("button", { name: "Manage watched address" });

  await expect(page.getByRole("button", { name: "Watch an address" })).toHaveCount(0);
  await connect.click();
  await expect(
    dialog.getByRole("button", { name: "Connect with Local fork wallet" })
  ).toBeVisible();
  const details = page.locator(".quote-details > .disclosure-summary");
  await expectAccordion(watch, details);
  await watch.press("Enter");
  await expectJoinedContent(dialog.locator(".watch-section"));
  await expect(watch).toHaveAttribute("aria-expanded", "true");
  const address = dialog.getByRole("textbox", { name: "Wallet address" });
  await expect(address).toBeFocused();
  await address.fill("0x123");
  await dialog.getByRole("button", { name: "Watch address", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("complete 0x wallet address");
  expect(reads).toEqual([]);
  await address.fill(` ${watched} `);
  await address.press("Enter");
  const sell = page.getByLabel("From token balance");
  const buy = page.getByLabel("To token balance");
  await expect(dialog).toHaveCount(0);
  await expect(connect).toBeFocused();
  await expect(page.getByText(watched, { exact: true })).toBeVisible();
  await expect(sell).toContainText("Balance loading…");
  await expect
    .poll(() => reads)
    .toEqual(
      expect.arrayContaining([
        { token: FROM.toLowerCase(), owner: watched },
        { token: TO.toLowerCase(), owner: watched },
      ])
    );
  const loadingPosition = await connect.boundingBox();
  releaseBalances.resolve(undefined);
  await expect(sell).toContainText("Balance: 12.5 USDC");
  await expect(buy).toContainText("Balance: 0 USDT");
  expect(await connect.boundingBox()).toEqual(loadingPosition);
  await expect(page.getByRole("button", { name: "Use 25% of sell balance" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve token spending" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);
  await expect.poll(() => senders.length).toBeGreaterThan(0);
  expect(senders.every((sender) => sender === null)).toBe(true);

  await connect.click();
  await expectAccordion(manage, details);
  await manage.click();
  await address.fill(replacement);
  await address.press("Enter");
  await expect(page.getByText(replacement, { exact: true })).toBeVisible();
  await expect(sell).toContainText("Balance: 3 USDC");
  await expect(buy).toContainText("Balance unavailable");

  await connect.click();
  await manage.click();
  await dialog.getByRole("button", { name: "Stop watching" }).click();
  await expect(sell).toHaveCount(0);
  await connect.click();
  await watch.click();
  await address.fill(watched);
  await address.press("Enter");
  await connect.click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await expect(page.getByText(watched, { exact: true })).toHaveCount(0);
  await expect(sell).toContainText("Balance: 55 USDC");
  await expect(page.getByRole("button", { name: "Use 25% of sell balance" })).toBeEnabled();
});

test("reads native and wrapped balances while keeping wrap and unwrap disabled", async ({
  page,
}) => {
  await fixture(page);
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        nativeAssets: {
          1: {
            chainId: 1,
            address: NATIVE_TOKEN,
            symbol: "ETH",
            name: "Ether",
            decimals: 18,
            wrapped,
          },
        },
      },
    })
  );
  await page.route(mainnet.rpcUrls.default.http[0], async (route) => {
    const { id, method, params } = route.request().postDataJSON();
    if (method === "eth_getBalance") expect(params).toEqual([watched, "latest"]);
    if (method === "eth_call") expect(params[0].to.toLowerCase()).toBe(wrapped.toLowerCase());
    expect(["eth_getBalance", "eth_call"]).toContain(method);
    const result = method === "eth_getBalance" ? toHex(2n * 10n ** 18n) : toHex(0n, { size: 32 });
    return route.fulfill({ json: { jsonrpc: "2.0", id, result } });
  });
  await page.goto(`/?chainId=1&from=${zeroAddress}&to=${wrapped}&amount=1`);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Select wallet provider" });
  await dialog.getByRole("button", { name: "Watch an address", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Wallet address" }).fill(watched);
  await dialog.getByRole("button", { name: "Watch address", exact: true }).click();
  await expect(page.getByLabel("From token balance")).toContainText("Balance: 2 ETH");
  await expect(page.getByLabel("To token balance")).toContainText("Balance: 0 WETH");
  await expect(page.getByRole("button", { name: "Wrap ETH", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Swap tokens", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unwrap WETH", exact: true })).toBeDisabled();
});
