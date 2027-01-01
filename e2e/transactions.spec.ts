import { test, expect } from "@playwright/test";
import { expectAccordion, expectJoinedContent } from "./accordion.js";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";
import {
  deferred,
  FROM,
  TO,
  SENDER,
  ROUTER,
} from "../packages/frontend/src/__tests__/quote-fixture.js";

test("keeps the approved trade and approval choice after canceling swap review", async ({
  page,
}) => {
  let approved = false;
  const curveSpender = "0x3333333333333333333333333333333333333333";
  await fixture(page, ({ quotes }) => {
    const approval = quotes.find((quote) => quote.provider === "curve")?.execution?.approval;
    if (approval) approval.spender = curveSpender;
  });
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method === "eth_call")
      return (params[0] as { data: string }).data.startsWith("0x70a08231")
        ? "0x5f5e100"
        : approved && !(params[0] as { data: string }).data.endsWith(curveSpender.slice(2))
          ? `0x${"f".repeat(64)}`
          : "0x0";
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    if (method === "eth_estimateGas") return "0x1d4c0";
    if (method === "eth_sendTransaction") {
      approved = true;
      return `0x${"1".repeat(64)}`;
    }
    if (method === "eth_getTransactionReceipt") return { status: "0x1" };
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await expect(page.getByRole("button", { name: "Approve token spending" })).toBeEnabled();
  await page.locator("details.provider-list summary").click();
  await page.getByRole("button", { name: "Select 0x" }).click();
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  await expect(dex.getByRole("heading")).toHaveText("0x");
  await expect(dex.getByRole("heading").getByRole("img")).toHaveCount(0);
  await expect(dex.locator(".amounts > strong")).toHaveText("99.95 USDT");
  await expect(dex.locator(".selected-price")).toHaveCount(0);
  await expect(dex.locator(".price-difference")).toContainText("less value vs curve");
  await expect(dex.getByRole("group", { name: "DEX average trade price" })).toContainText(
    "1 USDC = 0.9995 USDT"
  );
  await expect(dex.getByRole("button", { name: "0x: may keep positive slippage" })).toBeVisible();
  const info = dex.getByRole("button", { name: "About DEX prices and route details" });
  await info.click();
  await expect(dex.getByRole("link", { name: ROUTER })).toHaveAttribute(
    "href",
    `https://etherscan.io/address/${ROUTER}`
  );
  await expect(dex.getByRole("link", { name: curveSpender })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await dex.getByRole("button", { name: "Approve token spending" }).click();
  await expect(page.getByRole("button", { name: "Execute swap" })).toBeEnabled();
  await expect(dex.getByRole("button", { name: "Already approved" })).toHaveText("Approved ✓");
  await expect(dex.locator(".wallet-check")).toBeEmpty();
  await expect(page.getByRole("group", { name: "Quote from 0x", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review route needing approval" })).toBeVisible();
  await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Execute swap" })).toBeEnabled();
  await expect(page.getByRole("group", { name: "Quote from 0x", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Execute swap" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm Swap" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "0x", exact: true })).toBeVisible();
  await expect(dialog.getByRole("timer", { name: "Swap quote age" })).toHaveText(/^\d+s ago$/);
  await expect(dialog.getByRole("group", { name: "Average trade price" })).toContainText(
    "1 USDC = 0.9995 USDT"
  );
  await dialog.getByRole("button", { name: "Route and contract addresses" }).click();
  for (const address of [FROM, TO, ROUTER, SENDER]) {
    await expect(dialog.getByRole("link", { name: address })).toHaveAttribute(
      "href",
      `https://etherscan.io/address/${address}`
    );
  }
  await expect(dialog.getByRole("link", { name: curveSpender })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("link", { name: ROUTER })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Review route needing approval" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Select curve" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dex.getByRole("group", { name: "Quote from 0x", exact: true })).toBeVisible();
  await expect(dex.getByRole("button", { name: "Execute swap" })).toBeEnabled();
  await expect(dex.getByRole("button", { name: "Review route needing approval" })).toBeEnabled();
});

test("missing and worse DeFiLlama prices warn before the wallet receives the swap", async ({
  page,
}) => {
  // This scenario repeats connected quote refresh and confirmation across a reload.
  test.setTimeout(60_000);
  let shortfallBps: number | null = 0;
  let sends = 0;
  await fixture(
    page,
    (comparison) => {
      for (const quote of comparison.quotes) {
        quote.defillama_price_check =
          shortfallBps === null
            ? null
            : {
                worse_than_reference: shortfallBps > 0,
                shortfall_bps: shortfallBps,
                shortfall_usd: String(shortfallBps / 100),
              };
      }
    },
    60
  );
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method === "eth_call")
      return (params[0] as { data: string }).data.startsWith("0x70a08231")
        ? "0x5f5e100"
        : `0x${"f".repeat(64)}`;
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    if (method === "eth_estimateGas") return "0x1d4c0";
    if (method === "eth_sendTransaction") {
      sends++;
      return `0x${"1".repeat(64)}`;
    }
    if (method === "eth_getTransactionReceipt") return { status: "0x1" };
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  const swap = page.getByRole("button", { name: "Execute swap" });
  await expect(swap).toBeEnabled();
  const refreshPrice = async (shortfall: number | null) => {
    shortfallBps = shortfall;
    const response = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/quote" && url.searchParams.has("sender") && response.ok();
    });
    await page.getByRole("button", { name: "Refresh DEX quotes", exact: true }).click();
    await response;
    await expect(page.getByRole("status", { name: "Quote loading status" })).not.toHaveText(
      "Refreshing…"
    );
  };
  const dialog = page.getByRole("dialog", { name: "Confirm Swap" });
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const missing = "DeFiLlama price check unavailable";
  const position = () => swap.evaluate((button) => button.getBoundingClientRect().top + scrollY);
  const before = await position();
  await refreshPrice(null);
  await expect(dex.getByRole("alert")).toContainText(missing);
  expect(await position()).toBe(before);
  await swap.click();
  await expect(dialog.getByRole("alert")).toContainText(missing);
  await expect(dialog.getByRole("button", { name: "Swap Anyway", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(sends).toBe(0);
  await refreshPrice(59);
  await expect(dex.getByText(missing)).toHaveCount(0);
  await swap.click();
  await expect(dialog.getByRole("button", { name: "Confirm Swap", exact: true })).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await refreshPrice(60);
  await swap.click();
  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText("worse price than DeFiLlama");
  await expect(warning).toContainText("0.60% ($0.60) below");
  expect(sends).toBe(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(sends).toBe(0);

  await page.getByRole("button", { name: "Open settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const threshold = settings.getByLabel("DeFiLlama warning threshold (%)");
  await expect(threshold).toHaveValue("0.60");
  await threshold.fill("0.75");
  await settings.getByRole("button", { name: "Save threshold" }).click();
  await expect(settings.getByText("Warning threshold saved.")).toBeVisible();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await page.reload();
  await expect(swap).toBeEnabled();
  await swap.click();
  await expect(dialog.getByRole("button", { name: "Confirm Swap", exact: true })).toBeVisible();
  await expect(warning).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  await refreshPrice(75);
  await swap.click();
  await expect(warning).toContainText("0.75% ($0.75) below");
  await dialog.getByRole("button", { name: "Swap Anyway", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Swap confirmed ·" })).toBeVisible();
  expect(sends).toBe(1);
});

for (const side of ["from", "to"] as const) {
  test(`warns on the swap button when the selected ${side} token is blocked`, async ({ page }) => {
    const blocked = {
      chainId: 1,
      address: (side === "from" ? FROM : TO).toLowerCase(),
      blockSource: "Flashprofits",
      blockReason: "Listed for this test.",
      blockSourceUrl: "https://example.org/token-notice",
    };
    await page.addInitScript(() => {
      localStorage.setItem(
        "compare-dex-preferences",
        JSON.stringify({ chains: {}, tokenSafetyFilter: false })
      );
    });
    await page.emulateMedia({ colorScheme: side === "from" ? "light" : "dark" });
    const refresh = deferred<undefined>();
    let delayQuote = false;
    await fixture(page, async (comparison) => {
      if (delayQuote) await refresh.promise;
      for (const quote of comparison.quotes) quote.blocked_tokens = [blocked];
    });

    let sends = 0;
    await installWallet(page, 1, SENDER, async (method, params) => {
      if (method === "eth_call")
        return (params[0] as { data: string }).data.startsWith("0x70a08231")
          ? "0x5f5e100"
          : `0x${"f".repeat(64)}`;
      if (method === "eth_getBalance") return "0x8ac7230489e80000";
      if (method === "eth_gasPrice") return "0x4a817c800";
      if (method === "eth_estimateGas") return "0x1d4c0";
      if (method === "eth_sendTransaction") sends++;
      throw new Error(`Unexpected wallet method: ${method}`);
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();

    const swap = page.getByRole("button", { name: "Swap possibly malicious token", exact: true });
    await expect(swap).toBeEnabled();
    const red = await page.evaluate(() => {
      const sample = document.createElement("span");
      sample.style.color = "var(--red)";
      document.body.append(sample);
      const color = getComputedStyle(sample).color;
      sample.remove();
      return color;
    });
    await expect(swap).toHaveCSS("background-color", red);

    const position = () =>
      swap.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x: x + scrollX, y: y + scrollY, width, height };
      });
    const before = await position();
    delayQuote = true;
    try {
      await page.getByRole("button", { name: "Refresh DEX quotes", exact: true }).click();
      await expect(page.getByRole("status", { name: "Quote loading status" })).toHaveText(
        "Refreshing…"
      );
      await expect(swap).toBeEnabled();
      expect(await position()).toEqual(before);
    } finally {
      delayQuote = false;
      refresh.resolve(undefined);
    }
    await expect(swap).toBeEnabled();
    expect(await position()).toEqual(before);
    await swap.click();

    const dialog = page.getByRole("dialog", { name: "Confirm Swap" });
    await expect(dialog.getByText("This swap uses a blocked token")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Swap Anyway", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(sends).toBe(0);
  });
}

for (const scenario of [
  "reject approval",
  "reverted swap",
  "account change",
  "chain change",
] as const) {
  test(`transaction boundary: ${scenario}`, async ({ page }) => {
    await fixture(page);
    const sent: unknown[][] = [];
    await installWallet(page, 1, SENDER, async (method, params) => {
      if (method === "eth_call")
        return (params[0] as { data: string }).data.startsWith("0x70a08231")
          ? "0x5f5e100"
          : scenario === "reject approval"
            ? "0x0"
            : `0x${"f".repeat(64)}`;
      if (method === "eth_getBalance") return "0x8ac7230489e80000";
      if (method === "eth_gasPrice") return "0x4a817c800";
      if (method === "eth_estimateGas") return "0x1d4c0";
      if (method === "eth_sendTransaction") {
        sent.push(params);
        return `0x${"1".repeat(64)}`;
      }
      if (method === "eth_getTransactionReceipt") return { status: "0x0" };
      throw new Error(`Unexpected wallet method: ${method}`);
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
    await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
    await expect(
      page.locator(".venue-heading > .info-control .info-popover").first()
    ).toContainText("Simulation passed. Wallet checks required.");
    if (scenario === "reject approval") {
      await page.evaluate(() =>
        (
          window as unknown as { testWallet: { rejectNextTransaction(): void } }
        ).testWallet.rejectNextTransaction()
      );
      await page.getByRole("button", { name: "Approve token spending" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "Transaction canceled" })
      ).toBeVisible();
      expect(sent).toEqual([]);
      await expect(page.getByRole("button", { name: "Execute swap" })).toBeDisabled();
      return;
    }
    await page.getByRole("button", { name: "Execute swap" }).click();
    const dialog = page.getByRole("dialog", { name: "Confirm Swap" });
    await expect(dialog).toBeVisible();
    if (scenario === "reverted swap") {
      await dialog.getByRole("button", { name: "Confirm Swap", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "Transaction failed on chain" })
      ).toBeVisible();
      expect(sent).toHaveLength(1);
      await expect(page.getByText(/^Swap confirmed/)).toHaveCount(0);
    } else {
      await page.evaluate((scenario) => {
        const wallet = (
          window as unknown as {
            testWallet: { changeAccount(account: string): void; changeChain(chain: number): void };
          }
        ).testWallet;
        if (scenario === "account change")
          wallet.changeAccount("0x3333333333333333333333333333333333333333");
        else wallet.changeChain(8453);
      }, scenario);
      await expect(dialog).toBeHidden();
      expect(sent).toEqual([]);
      if (scenario === "chain change")
        await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);
      else {
        await page.getByRole("button", { name: "Execute swap" }).click();
        await expect(dialog).toContainText("0x3333333333333333333333333333333333333333");
        expect(sent).toEqual([]);
      }
    }
  });
}

for (const native of [false, true]) {
  test(`sell balance shortcuts fill exact ${native ? "native" : "ERC-20"} amounts`, async ({
    page,
  }, testInfo) => {
    if (testInfo.project.name === "mobile") await page.setViewportSize({ width: 320, height: 844 });
    await fixture(page);
    const token = native ? "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" : FROM;
    const raw = native ? 1234567890123456789n : 123456789n;
    let pendingBalance: Promise<undefined> | undefined;
    await installWallet(page, 1, SENDER, async (method, params) => {
      if (method === "eth_getBalance") {
        if (native) await pendingBalance;
        return `0x${(native ? raw : 10n ** 18n).toString(16)}`;
      }
      if (method === "eth_gasPrice") return "0x4a817c800";
      if (method === "eth_call") {
        if (!(params[0] as { data: string }).data.startsWith("0x70a08231")) return "0x0";
        if (!native) await pendingBalance;
        return `0x${raw.toString(16)}`;
      }
      throw new Error(`Unexpected wallet method ${method}`);
    });
    await page.goto(`/?chainId=1&from=${token}&to=${TO}&amount=1&mode=exactOut`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
    const balance = page.getByRole("button", { name: "From token balance", exact: true });
    const shortcut = (percent: number) =>
      page.getByRole("button", { name: `Use ${percent}% of sell balance`, exact: true });
    const [useQuarter, useHalf, useThreeQuarters] = [shortcut(25), shortcut(50), shortcut(75)];
    const positions = () =>
      Promise.all(
        [balance, useQuarter, useHalf, useThreeQuarters].map((button) => button.boundingBox())
      );
    const sell = page.locator("#sell-amount");
    const [quarter, half, threeQuarters] = native
      ? (["0.308641972530864197", "0.617283945061728394", "0.925925917592592591"] as const)
      : (["30.864197", "61.728394", "92.592591"] as const);
    await expect(useQuarter).toBeEnabled();
    const initial = await positions();
    const delayed = deferred<undefined>();
    pendingBalance = delayed.promise;
    try {
      await useQuarter.click();
      await expect(useHalf).toBeDisabled();
      await expect(balance).toBeDisabled();
      expect(await positions()).toEqual(initial);
    } finally {
      pendingBalance = undefined;
      delayed.resolve(undefined);
    }
    await expect(sell).toHaveValue(quarter);
    await expect(useQuarter).toBeEnabled();
    expect(await positions()).toEqual(initial);
    await useHalf.click();
    await expect(sell).toHaveValue(half);
    await useThreeQuarters.click();
    await expect(sell).toHaveValue(threeQuarters);
    await expect(page).not.toHaveURL(/mode=exactOut/);

    await balance.click();
    await expect(sell).toHaveValue(native ? "1.231687890123456789" : "123.456789");
    await expect(page.getByLabel("To token balance")).toBeVisible();
    expect(await page.getByLabel("To token balance").evaluate((el) => el.tagName)).toBe("SPAN");
    if (native) await expect(page.getByText(/estimated gas reserve was deducted/)).toBeVisible();
  });
}

test("zero balances keep prices visible and block an unfunded wallet", async ({
  page,
  isMobile,
}) => {
  await fixture(page);
  await installWallet(page, 1, SENDER, async (method) => {
    if (method === "eth_getBalance" || method === "eth_call") return "0x0";
    throw new Error(`Unexpected wallet method ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const providers = page.locator("details.provider-list");
  await expect(page.locator(".venue-card .amounts > strong")).toHaveText("99.98 USDT");
  const summary = providers.locator("summary");
  if (isMobile) await summary.tap();
  else await summary.click();
  await expect(providers).toHaveAttribute("open", "");
  await expect(providers.locator(".provider-entry")).toHaveCount(2);
  const refresh = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/quote" && url.searchParams.get("sender") === SENDER;
  });
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  expect(new URL((await refresh).url()).searchParams.get("approvalOnly")).toBe("true");
  await expect(providers).toHaveAttribute("open", "");
  await expect(providers.locator(".provider-entry").first()).toContainText(
    "Required approval gas cost: $2.00"
  );
  await expect(page.getByRole("button", { name: "Approve token spending" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
  await expect(page.getByLabel("From token balance")).toContainText("Balance: 0 USDC");
  await expect(page.getByLabel("To token balance")).toContainText("Balance: 0 USDT");
  await expect(
    page
      .locator(".quote-card .execution-status")
      .getByText("Insufficient USDC balance.", { exact: true })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);
});

test("missing native fee data prevents automatic balance entry", async ({ page }) => {
  await fixture(page);
  await installWallet(page, 1, SENDER, async (method) => {
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    throw new Error("Fee data unavailable");
  });
  await page.goto(
    `/?chainId=1&from=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE&to=${TO}&amount=0.01`
  );
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await page.getByRole("button", { name: "From token balance" }).click();
  await expect(page.getByText("Cannot fill balance: Fee data unavailable")).toBeVisible();
  await expect(page.locator("#sell-amount")).toHaveValue("0.01");
});

test("transaction links follow saved explorer preferences and retain the submitted chain", async ({
  page,
}) => {
  await fixture(page);
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method === "eth_call")
      return (params[0] as { data: string }).data.startsWith("0x70a08231")
        ? "0x5f5e100"
        : `0x${"f".repeat(64)}`;
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    if (method === "eth_estimateGas") return "0x1d4c0";
    if (method === "eth_sendTransaction") return `0x${"a".repeat(64)}`;
    if (method === "eth_getTransactionReceipt") return { status: "0x1" };
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  await page.getByRole("button", { name: "Open settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  expect((await settings.getByLabel(/Block explorer for/).boundingBox())?.width).toBeGreaterThan(
    200
  );
  await settings.getByLabel(/Block explorer for/).fill("https://eth.blockscout.com/");
  await settings.getByRole("button", { name: "Save explorer" }).click();
  await expect(settings.getByText("Explorer preference saved.")).toBeVisible();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await page.getByRole("button", { name: "Execute swap" }).click();
  await page
    .getByRole("dialog", { name: "Confirm Swap" })
    .getByRole("button", { name: "Confirm Swap", exact: true })
    .click();
  const status = page.locator(".wallet-message");
  await expect(status).toContainText("Swap confirmed");
  const link = status.getByRole("link");
  const hash = `0x${"a".repeat(64)}`;
  await expect(link).toHaveAttribute("href", `https://eth.blockscout.com/tx/${hash}`);
  await expect(link).toHaveAttribute("target", "_blank");
  const summary = status.locator("summary").filter({ hasText: "Transaction details" });
  const details = page.locator(".provider-list > .disclosure-summary");
  await expectAccordion(summary, details);
  await expectAccordion(page.locator(".tx-status summary"), details);
  const chevron = summary.locator(".disclosure-chevron");
  await expect(chevron).toHaveCSS("transform", "none");
  await summary.click();
  await expect(chevron).toHaveCSS("transform", "matrix(-1, 0, 0, -1, 0, 0)");
  await expectJoinedContent(status.locator("details"));
  await expect(status.getByText(hash, { exact: true })).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { testWallet: { changeChain(chain: number): void } }
    ).testWallet.changeChain(8453)
  );
  await expect(link).toHaveAttribute("href", `https://eth.blockscout.com/tx/${hash}`);
  await page.getByRole("button", { name: "Open settings", exact: true }).click();
  await settings.getByRole("button", { name: "Use chain default" }).click();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(link).toHaveAttribute("href", `https://etherscan.io/tx/${hash}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
});
