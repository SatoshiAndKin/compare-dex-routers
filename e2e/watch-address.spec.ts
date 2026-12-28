import { test, expect, type Page } from "@playwright/test";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
} from "viem";
import { mainnet } from "viem/chains";
import { packetToBytes } from "viem/ens";
import { NATIVE_TOKEN } from "../packages/frontend/src/lib/native.js";
import { expectAccordion, expectJoinedContent } from "./accordion.js";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";
import { deferred, FROM, TO, SENDER } from "../packages/frontend/src/__tests__/quote-fixture.js";

const watched = "0x1234567890123456789012345678901234567890";
const replacement = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const wrapped = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

async function watchQuoteFixture(page: Page) {
  await fixture(page, (comparison) => {
    const [best, preview] = comparison.quotes;
    if (!best || !preview) throw new Error("Expected two provider quotes");
    if (best.sender === replacement) {
      comparison.recommendation = null;
      comparison.recommendation_basis = "none";
      for (const quote of comparison.quotes) {
        quote.simulation_status = "failed";
        quote.execution = null;
      }
    }
    if (best.sender !== watched) return;
    comparison.gas_adjusted_rate = {
      native_raw_per_token: "500000000000000",
      native_decimals: 18,
      token_decimals: 6,
    };
    best.output_amount = "0.99";
    best.output_amount_raw = "990000";
    best.gas_cost_native = "0.000005";
    preview.simulation_status = "not_run";
    preview.sender = null;
    preview.execution = null;
    preview.gas_cost_native = null;
  });
}

test("resolves an ENS name and watches its full address without connecting", async ({ page }) => {
  await watchQuoteFixture(page);
  const releaseLookup = deferred<undefined>();
  const releaseCanceledLookup = deferred<undefined>();
  const resolver = mainnet.contracts.ensUniversalResolver.address;
  const resolverAbi = parseAbi([
    "function resolveWithGateways(bytes name, bytes data, string[] gateways) view returns (bytes result, address resolver)",
  ]);
  const queries: string[] = [];
  await page.route(mainnet.rpcUrls.default.http[0], async (route) => {
    const { id, method, params } = route.request().postDataJSON();
    if (method !== "eth_call") return route.fallback();
    const { to, data } = params[0];
    if (to.toLowerCase() === resolver.toLowerCase()) {
      const { args } = decodeFunctionData({ abi: resolverAbi, data });
      queries.push(args[0]);
      let address: Address = zeroAddress;
      if (args[0] === toHex(packetToBytes("wallet.eth"))) {
        await releaseLookup.promise;
        address = watched;
      } else if (args[0] === toHex(packetToBytes("late.eth"))) {
        await releaseCanceledLookup.promise;
        address = replacement;
      }
      const result = encodeFunctionResult({
        abi: resolverAbi,
        result: [encodeAbiParameters([{ type: "address" }], [address]), resolver],
      });
      return route.fulfill({ json: { jsonrpc: "2.0", id, result } });
    }
    expect(data).toMatch(/^0x70a08231/);
    expect(data.slice(-40)).toBe(watched.slice(2));
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: toHex(12_500_000n, { size: 32 }) },
    });
  });

  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=1`);
  const connect = page.getByRole("button", { name: "Connect wallet", exact: true }).first();
  await connect.click();
  const dialog = page.getByRole("dialog", { name: "Select wallet provider" });
  await dialog.getByRole("button", { name: "Watch an address", exact: true }).click();
  const address = dialog.getByRole("textbox", { name: /wallet address/i });
  const submit = dialog.getByRole("button", { name: "Watch address", exact: true });
  await address.fill("missing.eth");
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("no Ethereum address");

  await address.fill(" Wallet.ETH ");
  const before = await submit.boundingBox();
  await address.press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("Resolving ENS name…");
  await expect(submit).toBeDisabled();
  expect(await submit.boundingBox()).toEqual(before);
  await expect
    .poll(() => queries)
    .toEqual(["missing.eth", "wallet.eth"].map((name) => toHex(packetToBytes(name))));
  releaseLookup.resolve(undefined);

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("wallet.eth", { exact: true })).toBeVisible();
  await expect(page.getByText(watched, { exact: true })).toBeVisible();
  await expect(page.getByLabel("From token balance")).toContainText("Balance: 12.5 USDC");
  const request = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("sender") === watched
  );
  await page.getByRole("button", { name: "Compare Quotes" }).click();
  await request;
  await expect(page.getByText("≈ 0.98 USDT", { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has("sender")).toBe(false);
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);

  await connect.click();
  const manage = dialog.getByRole("button", { name: "Manage watched address" });
  await manage.click();
  await expect(address).toHaveValue("wallet.eth");
  await address.fill("late.eth");
  await submit.click();
  await expect.poll(() => queries.at(-1)).toBe(toHex(packetToBytes("late.eth")));
  await address.press("Escape");
  await connect.click();
  await manage.click();
  const delayed = page.waitForResponse((response) => {
    if (response.url() !== mainnet.rpcUrls.default.http[0]) return false;
    const { method, params } = response.request().postDataJSON();
    return method === "eth_call" && params[0].to.toLowerCase() === resolver.toLowerCase();
  });
  releaseCanceledLookup.resolve(undefined);
  await (await delayed).finished();
  await expect(address).toHaveValue("wallet.eth");
  await expect(page.getByText(replacement, { exact: true })).toHaveCount(0);
});

test("simulates a watched address while keeping wallet actions disabled", async ({ page }) => {
  await watchQuoteFixture(page);
  const releaseBalances = deferred<undefined>();
  let watchedBalance = 12_500_000n;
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
    const raw =
      token === FROM.toLowerCase() ? (owner === watched ? watchedBalance : 3_000_000n) : 0n;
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
  const details = page.locator(".provider-list > .disclosure-summary");
  await expectAccordion(watch, details);
  await watch.press("Enter");
  await expectJoinedContent(dialog.locator(".watch-section"));
  await expect(watch).toHaveAttribute("aria-expanded", "true");
  const address = dialog.getByRole("textbox", { name: "Wallet address or ENS name" });
  await expect(address).toBeFocused();
  await address.fill("0x123");
  await dialog.getByRole("button", { name: "Watch address", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("full 0x address or ENS name");
  expect(reads).toEqual([]);
  await address.fill(` ${watched} `);
  await address.press("Enter");
  const sell = page.getByRole("button", { name: "From token balance", exact: true });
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
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  await expect(dex.getByText("≈ 0.98 USDT", { exact: true })).toBeVisible();
  await expect(dex.getByRole("button", { name: "Connect wallet for gas estimates" })).toHaveCount(
    0
  );
  expect(senders).toContain(watched);

  watchedBalance = 12_345_678n;
  const maxQuote = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/quote" && url.searchParams.get("amount") === "12.345678";
  });
  await sell.click();
  await expect(page.locator("#sell-amount")).toHaveValue("12.345678");
  await expect(sell).toContainText("Balance: 12.345678 USDC");
  expect(new URL((await maxQuote).url()).searchParams.get("sender")).toBe(watched);
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);

  await connect.click();
  await expectAccordion(manage, details);
  await manage.click();
  await address.fill(replacement);
  await address.press("Enter");
  await expect(page.getByText(replacement, { exact: true })).toBeVisible();
  await expect(sell).toContainText("Balance: 3 USDC");
  await expect(buy).toContainText("Balance unavailable");
  await expect(dex.getByText("No matching DEX price", { exact: true })).toBeVisible();
  await page.getByText(/Provider results and failures/).click();
  await expect(page.getByText("0x — simulation failed")).toBeVisible();
  await expect(dex.getByRole("group", { name: "DEX average trade price" })).toHaveCount(0);
  await expect(dex.getByRole("button", { name: "Connect wallet for gas estimates" })).toHaveCount(
    0
  );
  expect(senders).toContain(replacement);
  expect(senders.at(-1)).toBe(replacement);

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

async function watchNativeBalance(page: Page) {
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Select wallet provider" });
  await dialog.getByRole("button", { name: "Watch an address", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Wallet address or ENS name" }).fill(watched);
  await dialog.getByRole("button", { name: "Watch address", exact: true }).click();
}

test("fills the watched native maximum with a gas reserve in Exact Input mode", async ({
  page,
}) => {
  await fixture(page);
  let gasPrice = toHex(20_000_000_000n);
  await page.route(mainnet.rpcUrls.default.http[0], async (route) => {
    const { id, method, params } = route.request().postDataJSON();
    if (method === "eth_getBalance") expect(params).toEqual([watched, "latest"]);
    const results = {
      eth_getBalance: toHex(1_234_567_890_123_456_789n),
      eth_call: toHex(0n, { size: 32 }),
      eth_gasPrice: gasPrice,
    };
    expect(Object.keys(results)).toContain(method);
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: results[method as keyof typeof results] },
    });
  });
  await page.goto(`/?chainId=1&from=${NATIVE_TOKEN}&to=${TO}&amount=1&mode=exactOut`);
  await watchNativeBalance(page);
  const balance = page.getByRole("button", { name: "From token balance" });
  const sell = page.locator("#sell-amount");
  await balance.click();
  await expect(sell).toHaveValue("1.231687890123456789");
  await expect(page).not.toHaveURL(/mode=exactOut/);
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);

  gasPrice = "0x0";
  await balance.click();
  await expect(page.getByText(/Gas fee data is unavailable/)).toBeVisible();
  await expect(sell).toHaveValue("1.231687890123456789");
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
    const results = {
      eth_getBalance: toHex(2n * 10n ** 18n),
      eth_call: toHex(0n, { size: 32 }),
      eth_getCode: "0x6000",
      eth_estimateGas: toHex(30_000n),
      eth_gasPrice: "0x1",
    };
    expect(Object.keys(results)).toContain(method);
    const result = results[method as keyof typeof results];
    return route.fulfill({ json: { jsonrpc: "2.0", id, result } });
  });
  await page.goto(`/?chainId=1&from=${zeroAddress}&to=${wrapped}&amount=1`);
  await watchNativeBalance(page);
  await expect(page.getByLabel("From token balance")).toContainText("Balance: 2 ETH");
  await expect(page.getByLabel("To token balance")).toContainText("Balance: 0 WETH");
  await page.getByRole("button", { name: "From token balance" }).click();
  await expect(page.locator("#sell-amount")).toHaveValue("1.999999999999964");
  await expect(page.getByRole("button", { name: "Wrap ETH", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Swap tokens", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unwrap WETH", exact: true })).toBeDisabled();
});
