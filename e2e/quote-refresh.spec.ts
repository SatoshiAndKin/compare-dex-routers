import { test, expect, type Locator } from "@playwright/test";
import { formatUnits, parseUnits } from "viem";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";
import {
  FROM,
  TO,
  SENDER,
  ROUTER,
  deferred,
} from "../packages/frontend/src/__tests__/quote-fixture.js";

for (const [mode, provider, amount] of [
  ["exactIn", "curve", "99.98 USDT"],
  ["exactOut", "0x", "99.95 USDC"],
] as const) {
  test(`selects the best ${mode} price before wallet connection`, async ({ page }) => {
    await fixture(page);
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&mode=${mode}`);
    const dex = page.getByRole("region", { name: "DEX router quotes" });
    await expect(dex.getByRole("heading")).toContainText(provider);
    await expect(dex.locator(".amounts > strong")).toHaveText(amount);
    await expect(dex.locator(".selected-price")).toHaveCount(0);
    await expect(dex.getByRole("group", { name: `Quote from ${provider}` })).toBeVisible();
    await dex.getByRole("button", { name: "About DEX prices" }).click();
    await expect(dex.getByText("Quote only", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.locator("details.provider-list summary").click();
    await expect(page.getByRole("button", { name: `Select ${provider}` })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const other = provider === "curve" ? "0x" : "curve";
    await page.getByRole("button", { name: `Select ${other}` }).click();
    await expect(dex.getByRole("heading")).toHaveText(other);
    await expect(dex.getByRole("heading").getByRole("img")).toHaveCount(0);
    await expect(dex.locator(".amounts > strong")).toHaveText(
      mode === "exactIn" ? "99.95 USDT" : "99.98 USDC"
    );
    await expect(dex.locator(".price-difference")).toContainText(
      `${mode === "exactIn" ? "less value" : "higher cost"} vs ${provider}`
    );
    await expect(dex.locator(".selected-price")).toHaveCount(0);
    await expect(
      page.getByRole("article", { name: provider }).getByRole("img", { name: "Best quoted price" })
    ).toBeVisible();
    await dex.getByRole("button", { name: "Show best quoted price" }).click();
    await expect(dex.getByRole("heading")).toContainText(provider);
    await expect(dex.getByRole("heading").getByRole("img")).toBeVisible();
  });
}

test("pauses input-driven quotes after a rate limit response", async ({ page }) => {
  await fixture(page);
  let requests = 0;
  await page.route("**/api/quote?**", (route) => {
    requests++;
    if (requests > 1) return route.fallback();
    return route.fulfill({
      status: 429,
      headers: { "Retry-After": "60" },
      json: { error: "Rate limited" },
    });
  });

  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const message = page.getByRole("alert").filter({ hasText: "Too many requests" });
  await expect(message).toBeVisible();
  await page.locator("#sell-amount").fill("200");
  await expect(page.getByRole("button", { name: "Compare Quotes", exact: true })).toBeEnabled();
  expect(requests).toBe(1);

  await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
  await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
  expect(requests).toBe(2);
});

test("explains and skips positive-slippage routers using the saved browser preference", async ({
  page,
}) => {
  await fixture(page, (comparison) => {
    const [first, second] = comparison.quotes;
    if (!first || !second) throw new Error("Expected two provider quotes");
    first.provider = "nordstern";
    first.output_amount_raw = "100000000";
    first.output_amount = "100";
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const warning = dex.getByRole("button", { name: "nordstern: keeps positive slippage" });
  await expect(dex.getByText("nordstern", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Quote from nordstern" })).toBeVisible();
  await warning.click();
  await expect(dex.getByText(/the router keeps the surplus/)).toBeVisible();
  await warning.click();

  const open = page.getByRole("button", { name: "Open settings" });
  const close = page.getByRole("button", { name: "Close settings" });
  const filter = page.getByRole("checkbox", { name: "Skip routers that keep positive slippage" });
  await open.click();
  await expect(filter).not.toBeChecked();
  await filter.check();
  await close.click();
  await expect(page.getByRole("group", { name: "Quote from curve" })).toBeVisible();
  await expect(warning).toHaveCount(0);
  await page.getByText(/Provider results and failures/).click();
  await expect(page.getByRole("button", { name: "Select nordstern" })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("group", { name: "Quote from curve" })).toBeVisible();
  await open.click();
  await expect(filter).toBeChecked();
  await filter.uncheck();
  await close.click();
  await expect(page.getByRole("group", { name: "Quote from nordstern" })).toBeVisible();
});

test("shows compact provider headings, price gaps and visible Select buttons", async ({
  page,
  isMobile,
}, info) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ colorScheme: isMobile ? "dark" : "light" });
  await fixture(page, ({ quotes }) => {
    const [best, second] = quotes;
    if (!best || !second) throw new Error("Expected two provider quotes");
    best.output_amount = "6.530953608172680278";
    best.output_amount_raw = "6530953608172680278";
    second.output_amount = "6.530597679170389473";
    second.output_amount_raw = "6530597679170389473";
    second.provider = "Flashprofits HiGHS";
    for (const quote of quotes) {
      quote.trade_value_usd = quote.output_amount;
      quote.approval_gas_used = null;
      quote.approval_gas_cost_native = null;
    }
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const summary = page.getByRole("region", { name: "DEX router quotes" });
  await expect(summary).toContainText("<0.01% (<$0.01) more value vs Flashprofits HiGHS");
  const title = summary.getByRole("heading").getByText("0x", { exact: true });
  const triangle = summary.getByRole("button", { name: "0x: may keep positive slippage" });
  const star = summary.getByRole("heading").getByRole("img");
  await expect(triangle).toBeVisible();
  const [starBox, titleBox, triangleBox] = await Promise.all([
    star.boundingBox(),
    title.boundingBox(),
    triangle.boundingBox(),
  ]);
  if (!starBox || !titleBox || !triangleBox) throw new Error("Expected the DEX heading controls");
  expect(starBox.x + starBox.width).toBeLessThanOrEqual(titleBox.x);
  expect(triangleBox.x - titleBox.x - titleBox.width).toBeCloseTo(4, 0);
  expect(triangleBox.width).toBe(44);
  expect(triangleBox.y + triangleBox.height / 2).toBeCloseTo(titleBox.y + titleBox.height / 2, 0);
  await expect(summary.locator(".amounts .slippage-warning")).toHaveCount(0);
  await page.getByText(/Provider results and failures/).click();
  const best = page.getByRole("article", { name: "0x" });
  const second = page.getByRole("article", { name: "Flashprofits HiGHS" });
  const heading = best.getByRole("heading", { name: "0x" });
  const warning = best.getByRole("button", { name: "0x: may keep positive slippage" });
  await expect(heading).toBeVisible();
  const [nameBounds, warningBounds] = await Promise.all([
    heading.boundingBox(),
    warning.boundingBox(),
  ]);
  if (!nameBounds || !warningBounds) throw new Error("Expected the router heading and warning");
  const warningGap = warningBounds.x - (nameBounds.x + nameBounds.width);
  expect(warningGap).toBeGreaterThanOrEqual(0);
  expect(warningGap).toBeLessThan(10);
  expect(warningBounds.width).toBe(44);
  await expect(best.getByRole("img", { name: "Best quoted price" })).toBeVisible();
  await expect(best).toContainText("<0.01% (<$0.01) ahead of Flashprofits HiGHS");
  await expect(second).toContainText("<0.01% (<$0.01) behind 0x");
  await expect(second).toContainText("Gas cost: Requires simulation");
  await expect(second).toContainText("6.530597679170389473 USDT");
  for (const card of [best, second]) {
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  const select = second.getByRole("button", { name: "Select Flashprofits HiGHS", exact: true });
  await expect(select).toHaveCSS("border-top-style", "solid");
  await expect(select).toHaveCSS("border-top-width", "1px");
  await expect(select).toHaveCSS("height", "44px");
  const fill = await select.evaluate((button) => getComputedStyle(button).backgroundColor);
  const cardFill = await second.evaluate((card) => getComputedStyle(card).backgroundColor);
  expect(fill).not.toBe("rgba(0, 0, 0, 0)");
  expect(fill).not.toBe(cardFill);
  await page
    .locator("details.provider-list")
    .screenshot({ path: info.outputPath("providers.png") });
  await select.click();
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(select).toHaveText("Selected");
  await expect(select).not.toHaveCSS("background-color", fill);
  await warning.click();
  await expect(warning).toHaveAttribute("aria-expanded", "true");
  await expect(second.getByRole("button")).toHaveAttribute("aria-pressed", "true");
});

test("offers one wallet action per preview section without changing the selected route", async ({
  page,
  isMobile,
}) => {
  await fixture(page, ({ quotes }) => {
    for (const quote of quotes) {
      quote.approval_gas_used = null;
      quote.approval_gas_cost_native = null;
    }
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const route = page.getByRole("region", { name: "DEX router quotes" });
  const picker = page.getByRole("dialog", { name: "Select wallet provider" });

  async function checkAction(section: Locator, name: string, returnFocus?: Locator) {
    const action = section.getByRole("button", { name, exact: true });
    await expect(action).toBeEnabled();
    await expect(section.getByRole("button", { name: /connect wallet/i })).toHaveCount(1);
    if (isMobile) await action.tap();
    else await action.press("Enter");
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Close wallet menu" }).click();
    await expect(returnFocus ?? action).toBeFocused();
  }

  const info = route.getByRole("button", { name: "About DEX prices" });
  await info.click();
  await checkAction(
    route.locator(".venue-heading > .info-control .info-popover:visible"),
    "Connect wallet to simulate",
    info
  );
  await expect(info).toHaveAttribute("aria-expanded", "false");
  const providers = page.locator("details.provider-list");
  await providers.locator("summary").click();
  await expect(providers.locator(".provider-entry")).toHaveCount(2);
  await expect(providers.locator(".provider-entry button button")).toHaveCount(0);
  await checkAction(providers, "Connect wallet to simulate routes");
  await expect(providers.getByRole("button", { name: "Select curve" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(route.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
});

for (const wallet of ["preview", "approved", "needs approval"]) {
  test(`keeps ${wallet} quotes in place while refreshing`, async ({ page }, info) => {
    const connected = wallet !== "preview";
    const approved = wallet === "approved";
    const approve = page.locator(".approve-btn");
    const swap = page.getByRole("button", { name: "Execute swap" });
    await fixture(page, (comparison) => {
      if (!approved) return;
      // Value the illustrated USDT output at $1 per token and ETH at $2,000.
      const nativePerUsdt = parseUnits("0.0005", 18);
      if (comparison.recommendation_basis === "gas_adjusted") {
        comparison.gas_adjusted_rate = {
          native_raw_per_token: nativePerUsdt.toString(),
          native_decimals: 18,
          token_decimals: 6,
        };
      }
      for (const quote of comparison.quotes) {
        quote.trade_value_usd = quote.output_amount;
        const outputNative = (BigInt(quote.output_amount_raw) * nativePerUsdt) / 1_000_000n;
        quote.trade_value_native = formatUnits(outputNative, 18);
        if (quote.gas_cost_native === null) continue;
        const net = outputNative - parseUnits(quote.gas_cost_native, 18);
        quote.net_value_native = formatUnits(net, 18);
        quote.net_value_usd = formatUnits(net * 2_000n, 18);
      }
    });
    if (connected) {
      await installWallet(page, 1, SENDER, async (method, params) => {
        if (method === "eth_call")
          return (params[0] as { data: string }).data.startsWith("0x70a08231")
            ? "0x11e1a300"
            : approved
              ? `0x${"f".repeat(64)}`
              : "0x0";
        if (method === "eth_getBalance") return "0x8ac7230489e80000";
        if (method === "eth_gasPrice") return "0x4a817c800";
        throw new Error(`Unexpected wallet method: ${method}`);
      });
    }
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    if (connected) {
      await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
      await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
      await expect(approved ? swap : approve).toBeEnabled();
    }
    const amount = page.locator(".venue-card .amounts > strong");
    await expect(amount).toHaveText("99.98 USDT");
    if (!connected) {
      const route = page.getByRole("region", { name: "Selected DEX route" });
      const connect = page.getByRole("button", { name: "Connect wallet", exact: true });
      await expect(connect).toHaveCount(1);
      await expect(
        route.getByRole("button", { name: "Connect wallet for gas estimates" })
      ).toHaveCount(1);
      await connect.click();
      const picker = page.getByRole("dialog", { name: "Select wallet provider" });
      await expect(picker).toBeVisible();
      await picker.getByRole("button", { name: "Close wallet menu" }).click();
      await expect(connect).toBeFocused();
    }
    const providers = page.locator("details.provider-list");
    await providers.locator("summary").click();
    await page.getByRole("button", { name: "Select curve" }).click();
    await expect(amount).toHaveText("99.98 USDT");
    if (connected) {
      await expect(approved ? swap : approve).toBeEnabled();
      await expect(page.locator(".quote-refresh-spinner")).toHaveCount(0);
    }
    if (approved) {
      await expect(providers.getByRole("article").getByRole("heading")).toHaveText(["curve", "0x"]);
      const selected = providers.getByRole("article", { name: "curve" });
      await expect(selected.locator(".provider-amounts")).toHaveCount(0);
      await expect(
        providers.getByRole("article", { name: "0x" }).locator(".provider-amounts dd")
      ).toHaveText("99.95 USDT");
      await expect(selected.getByRole("img", { name: "Best simulated route" })).toBeVisible();
      await expect(selected).toContainText("0.03% ($0.03) ahead of 0x");
      await expect(selected).toContainText("Simulated output value: $99.98");
      await expect(selected).toContainText("Estimated gas cost: $4.80 (0.0024 ETH)");
      await expect(selected).toContainText("Estimated output value after gas: $95.18");
      await expect(providers.getByRole("article", { name: "0x" })).toContainText(
        "Simulated output value: $99.95"
      );
      await providers.screenshot({ path: info.outputPath("simulated-providers.png") });
    }
    const buttonPositions = () =>
      page.locator(".approve-btn, .swap-btn, .select-provider").evaluateAll((buttons) =>
        buttons.map((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return { x: x + window.scrollX, y: y + window.scrollY, width, height };
        })
      );
    const beforeButtons = await buttonPositions();
    const card = page.locator(".quote-card");
    const position = () =>
      card.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top + window.scrollY, width: rect.width, height: rect.height };
      });
    const before = await position();
    const release = deferred<boolean>();
    await page.route("**/api/quote?**", async (route) => {
      await release.promise;
      await route.fallback();
    });
    const requested = page.waitForRequest((request) => request.url().includes("/api/quote?"));
    await page.locator("#sell-amount").fill("200");
    const dex = page.getByRole("region", { name: "DEX router quotes" });
    const status = dex.getByRole("status", { name: "Quote loading status" });
    await expect(status).toHaveText("Refreshing…");
    const timer = dex.getByRole("timer", { name: "DEX quote age" });
    await expect(timer).toHaveText(/^\d+s ago$/);
    await requested;
    await expect(amount).toHaveCount(0);
    await expect(providers).toHaveAttribute("open", "");
    await expect(page.getByRole("button", { name: "Select curve" })).toBeDisabled();
    if (connected) {
      for (const button of [approve, swap]) {
        await expect(button).toBeDisabled();
        await expect(button).toHaveAttribute("aria-busy", "true");
        const spinner = button.locator(".quote-refresh-spinner");
        await expect(spinner).toBeVisible();
        await expect(spinner).toHaveCSS("animation-name", "spin");
      }
      await expect(
        page.locator(".venue-heading > .info-control .info-popover").first()
      ).toContainText("Simulation passed. Wallet checks required.");
    }
    expect(await buttonPositions()).toEqual(beforeButtons);
    expect(await position()).toEqual(before);
    release.resolve(true);
    await expect(timer).toHaveText(/^\d+s ago$/);
    await expect(page.locator(".quote-refresh-spinner")).toHaveCount(0);
    if (connected) {
      await expect(approved ? swap : approve).toBeEnabled();
      await expect(approved ? approve : swap).toBeDisabled();
    }
    await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
    await expect(page.getByRole("article", { name: "curve" })).not.toContainText("200 USDC");
    await expect(providers).toHaveAttribute("open", "");
  });
}

test("shows a fresh approved trade and offers a better trade needing approval", async ({
  page,
}) => {
  const newSpender = "0x3333333333333333333333333333333333333333";
  const approvals: string[] = [];
  await fixture(page, ({ quotes }) => {
    const [zeroX, curve] = quotes;
    if (!zeroX?.execution?.approval || !curve?.execution?.approval) return;
    zeroX.execution.approval.spender = newSpender;
    if (approvals.length > 0) {
      zeroX.output_amount = "101";
      zeroX.output_amount_raw = "101000000";
      curve.output_amount = "99.97";
      curve.output_amount_raw = "99970000";
    }
  });
  await installWallet(page, 1, SENDER, async (method, params) => {
    switch (method) {
      case "eth_call": {
        const { data } = params[0] as { data: string };
        if (data.startsWith("0x70a08231")) return "0x5f5e100";
        return approvals.length > 0 && data.endsWith(ROUTER.slice(2))
          ? `0x${"f".repeat(64)}`
          : "0x0";
      }
      case "eth_getBalance":
        return "0x8ac7230489e80000";
      case "eth_gasPrice":
        return "0x4a817c800";
      case "eth_estimateGas":
        return "0x1d4c0";
      case "eth_sendTransaction": {
        const { data } = params[0] as { data: string };
        expect(data).toMatch(/^0x095ea7b3/);
        approvals.push(data);
        return `0x${"a".repeat(64)}`;
      }
      case "eth_getTransactionReceipt":
        return { status: "0x1" };
      default:
        throw new Error(`Unexpected wallet method: ${method}`);
    }
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();

  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const approve = dex.getByRole("button", { name: "Approve token spending" });
  await expect(dex.getByRole("heading")).toContainText("curve");
  await approve.click();

  await expect(dex.getByRole("button", { name: "Execute swap" })).toBeEnabled();
  await expect(dex.getByRole("heading")).toContainText("curve");
  await expect(dex.locator(".amounts > strong")).toHaveText("99.97 USDT");
  await expect(dex.getByText("Better trade with another approval · 0x")).toBeVisible();
  await dex.getByRole("button", { name: "Review route needing approval" }).click();
  await expect(dex.getByRole("heading")).toContainText("0x");
  await expect(dex.locator(".amounts > strong")).toHaveText("101 USDT");
  await expect(approve).toBeEnabled();
  expect(approvals).toHaveLength(1);
});

for (const action of ["Approve", "Swap"] as const) {
  const testName =
    action === "Swap"
      ? "refreshes all three approved routes and reviews the best route before swap confirmation"
      : "can start approval while a manual wallet quote is refreshing";
  test(testName, async ({ page }) => {
    const start = new Date("2026-01-01T00:00:00Z");
    await page.clock.install({ time: start });
    const isSwap = action === "Swap";
    const unapprovedSpender = "0x3333333333333333333333333333333333333333";
    let swapRefresh = false;
    await fixture(page, (comparison) => {
      if (!isSwap) return;
      const [zeroX, curve] = comparison.quotes;
      if (!zeroX?.execution?.approval || !curve?.execution?.approval) return;
      curve.execution.approval.spender = unapprovedSpender;
      curve.quote_block = {
        number: "122",
        source: "reference",
        timestamp: start.getTime() / 1000 + 1,
      };
      for (const [provider, spender, amount, raw] of [
        ["kyberswap", "0x4444444444444444444444444444444444444444", "98.73025", "98730250"],
        ["lifi", "0x5555555555555555555555555555555555555555", "97", "97000000"],
      ]) {
        comparison.quotes.push({
          ...zeroX,
          provider,
          quote_block:
            swapRefresh && provider === "kyberswap"
              ? { number: "123", source: "provider", timestamp: start.getTime() / 1000 + 113 }
              : undefined,
          output_amount: swapRefresh ? amount : zeroX.output_amount,
          trade_value_usd: swapRefresh ? amount : zeroX.trade_value_usd,
          output_amount_raw: swapRefresh ? raw : zeroX.output_amount_raw,
          execution: {
            ...zeroX.execution,
            data: provider === "kyberswap" ? "0x1234" : "0x5678",
            approval: { ...zeroX.execution.approval, spender },
          },
        });
      }
      if (swapRefresh) {
        zeroX.output_amount = "96";
        zeroX.output_amount_raw = "96000000";
      }
    });
    const quote = deferred<boolean>();
    const wallet = deferred<boolean>();
    let promptRequested = false;
    const requests: (string | null)[] = [];
    const checkedSpenders = new Set<string>();
    await installWallet(page, 1, SENDER, async (method, params) => {
      if (method === "eth_call") {
        const { data } = params[0] as { data: string };
        if (data.startsWith("0xdd62ed3e")) checkedSpenders.add(data.slice(-40));
        return data.startsWith("0x70a08231")
          ? "0x5f5e100"
          : !isSwap || data.endsWith(unapprovedSpender.slice(2))
            ? "0x0"
            : `0x${"f".repeat(64)}`;
      }
      if (method === "eth_getBalance") return "0x8ac7230489e80000";
      if (method === "eth_gasPrice") return "0x4a817c800";
      if (method === "eth_estimateGas") return "0x1d4c0";
      if (method === "eth_sendTransaction") {
        if (isSwap) expect(params[0]).toMatchObject({ data: "0x1234" });
        promptRequested = true;
        await wallet.promise;
        throw Object.assign(new Error("Mock wallet canceled"), { code: 4001 });
      }
      throw new Error(`Unexpected wallet method: ${method}`);
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
    const actionButton = page.getByRole("button", {
      name: action === "Approve" ? "Approve token spending" : "Execute swap",
    });
    await expect(actionButton).toBeEnabled();
    if (isSwap) await expect.poll(() => checkedSpenders.size).toBe(4);
    await page.locator("details.provider-list summary").click();
    await page.getByRole("button", { name: "Select curve" }).click();
    await expect(actionButton).toBeEnabled();
    checkedSpenders.clear();
    await page.route("**/api/quote?**", async (route) => {
      requests.push(new URL(route.request().url()).searchParams.get("provider"));
      await quote.promise;
      await route.fallback();
    });
    const requested = page.waitForRequest((request) => request.url().includes("/api/quote?"));
    if (!isSwap) {
      await page.getByRole("button", { name: "Refresh DEX quotes" }).click();
      await requested;
      await expect(actionButton).toBeEnabled();
    }
    swapRefresh = isSwap;
    if (isSwap) await page.clock.pauseAt(start.getTime() + 120_000);
    await actionButton.click();
    await requested;
    expect(promptRequested).toBe(false);

    if (action === "Swap") {
      const dialog = page.getByRole("dialog", { name: "Confirm Swap" });
      const confirm = dialog.getByRole("button", { name: "Confirm Swap" });
      const status = dialog.getByRole("status");
      await expect(status).toHaveText("Refreshing approved routes…");
      await expect(confirm).toBeDisabled();
      const age = dialog.getByRole("timer", { name: "Swap quote age" });
      await expect(age).toHaveText("1:59 ago");
      expect(checkedSpenders.size).toBe(0);
      const position = await confirm.boundingBox();
      const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
      const cancelPosition = await cancel.boundingBox();
      quote.resolve(true);
      await expect(confirm).toBeEnabled();
      await expect(age).toHaveText("7s ago");
      await page.clock.runFor(1000);
      await expect(age).toHaveText("8s ago");
      await expect(status).toHaveText("Receive 1.25% ($1.25) less than original quote");
      await expect(dialog.locator(".trade-amount").last()).toHaveText("98.73025 USDT");
      await dialog.getByRole("button", { name: "Route and contract addresses" }).click();
      await expect(
        dialog.getByRole("link", { name: "0x4444444444444444444444444444444444444444" })
      ).toBeVisible();
      await expect(dialog.getByRole("link", { name: unapprovedSpender })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("kyberswap", { exact: true })).toBeVisible();
      expect(await confirm.boundingBox()).toEqual(position);
      expect(await cancel.boundingBox()).toEqual(cancelPosition);
      await confirm.click();
    } else {
      const preparing = page.getByRole("button", { name: "Preparing…" });
      await expect(preparing).toBeDisabled();
      await expect(preparing.locator(".quote-refresh-spinner")).toBeVisible();
      quote.resolve(true);
    }
    await expect(page.locator(".wallet-check")).toHaveText(
      `Confirm ${action === "Approve" ? "approval" : "swap"} in your wallet.`
    );
    await expect.poll(() => promptRequested).toBe(true);
    const expectedRequests = isSwap ? ["0x", "kyberswap", "lifi"] : [null];
    expect(requests.toSorted()).toEqual(expectedRequests);
    wallet.resolve(true);
    await expect(page.locator(".wallet-check")).not.toContainText("in your wallet");
    await page.clock.runFor(16_000);
    expect(requests.toSorted()).toEqual(expectedRequests);
  });
}

for (const mode of ["exactIn", "exactOut"] as const) {
  test(`follows recommendation changes and shows ${mode} comparison costs`, async ({ page }) => {
    let curveWins = true;
    let raw = false;
    await fixture(page, (comparison) => {
      comparison.recommendation_basis = raw ? "raw_amount" : "gas_adjusted";
      comparison.recommendation_reason = raw
        ? "Gas comparison unavailable."
        : "Comparable gas estimates available.";
      comparison.gas_adjusted_rate = {
        native_raw_per_token: "500000000000000",
        native_decimals: 18,
        token_decimals: 6,
      };
      for (const quote of comparison.quotes) {
        if (quote.provider === "curve") {
          const amount = curveWins ? "102" : "99";
          if (mode === "exactIn") {
            quote.output_amount = amount;
            quote.output_amount_raw = parseUnits(amount, 6).toString();
          } else {
            quote.input_amount = curveWins ? "98" : "101";
            quote.input_amount_raw = parseUnits(quote.input_amount, 6).toString();
          }
        }
        quote.net_value_native =
          quote.provider === "curve"
            ? mode === "exactIn"
              ? "0.497"
              : "0.503"
            : mode === "exactIn"
              ? "0.4976"
              : "0.5024";
        quote.net_value_usd =
          quote.provider === "curve"
            ? mode === "exactIn"
              ? "994"
              : "1006"
            : mode === "exactIn"
              ? "995.2"
              : "1004.8";
        quote.gas_cost_usd = quote.provider === "curve" ? "6" : "4.8";
        quote.approval_gas_cost_usd = quote.provider === "curve" ? "1.2" : "0";
        quote.approval_gas_used = quote.provider === "curve" ? "30000" : "0";
        quote.approval_gas_cost_native = quote.provider === "curve" ? "0.0006" : "0";
        quote.gas_cost_native = quote.provider === "curve" ? "0.003" : "0.0024";
      }
    });
    await installWallet(page, 1, SENDER, async (method, params) => {
      if (method === "eth_call")
        return (params[0] as { data: string }).data.startsWith("0x70a08231")
          ? "0x5f5e100"
          : `0x${"f".repeat(64)}`;
      if (method === "eth_getBalance") return "0x8ac7230489e80000";
      if (method === "eth_gasPrice") return "0x4a817c800";
      throw new Error(`Unexpected wallet method: ${method}`);
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&mode=${mode}`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
    await expect(
      page.locator(".venue-heading > .info-control .info-popover").first()
    ).toContainText("Simulation passed.");
    await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
    await page.locator("details.provider-list summary").click();
    const label =
      mode === "exactIn"
        ? "Estimated output value after gas"
        : "Estimated input cost including gas";
    const value = mode === "exactIn" ? "$994.00" : "$1,006.00";
    await expect(page.locator(".venue-heading .quote-costs")).toContainText(`${label}: ${value}`);
    for (const provider of ["0x", "curve"]) {
      const row = page.getByRole("article", { name: provider });
      await expect(row).toContainText(
        `Estimated gas cost: ${provider === "curve" ? "$6.00" : "$4.80"}`
      );
      await expect(row).toContainText(
        `Required approval gas cost: ${provider === "curve" ? "$1.20 (included above)" : "None needed"}`
      );
      await expect(row).toContainText(
        `${label}: ${provider === "curve" ? value : mode === "exactIn" ? "$995.20" : "$1,004.80"}`
      );
    }
    curveWins = false;
    await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
    await expect(page.getByRole("group", { name: "Quote from 0x", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Select curve" }).click();
    await expect(page.getByRole("button", { name: "Select curve" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByRole("button", { name: "Use recommended route" })).toBeVisible();
    await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
    await expect(page.getByRole("group", { name: "Quote from 0x", exact: true })).toBeVisible();
    raw = true;
    await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
    await page.getByRole("button", { name: "About DEX prices" }).click();
    await expect(page.getByText(/Ranking by raw/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(new RegExp(label))).toHaveCount(0);
    await expect(page.getByRole("article", { name: "curve" })).toContainText(
      "Estimated gas cost (excluded from ranking): $6.00"
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
  });
}

test("waits for simulation when a wallet connects and only displays simulated prices", async ({
  page,
}) => {
  const requested = deferred<boolean>();
  const release = deferred<boolean>();
  await fixture(page, async ({ quotes }) => {
    const [simulated, preview] = quotes;
    if (!simulated?.sender || !preview) return;
    requested.resolve(true);
    await release.promise;
    simulated.quoted_output_amount = "100.55";
    simulated.output_amount = "98.25";
    simulated.output_amount_raw = "98250000";
    preview.simulation_status = "not_run";
    preview.execution = null;
  });
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method === "eth_call")
      return (params[0] as { data: string }).data.startsWith("0x70a08231")
        ? "0x5f5e100"
        : `0x${"f".repeat(64)}`;
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  await expect(dex.locator(".amounts > strong")).toHaveText("99.98 USDT");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await requested.promise;
  const refresh = dex.getByRole("button", { name: "Refresh DEX quotes" });
  const position = () => refresh.evaluate((el) => el.getBoundingClientRect().top + scrollY);
  const before = await position();
  try {
    await expect(dex.locator(".amounts > strong")).toHaveCount(0);

    await expect(dex.getByRole("group", { name: "DEX average trade price" })).toHaveCount(0);
  } finally {
    release.resolve(true);
  }
  await expect(dex.locator(".amounts > strong")).toHaveText("98.25 USDT");
  expect(await position()).toBe(before);

  await dex.getByRole("button", { name: "About DEX prices" }).click();
  await expect(dex).not.toContainText("100.55 USDT");
  await page.keyboard.press("Escape");
  await page.getByText(/Provider results and failures/).click();
  await expect(page.getByText("99.98 USDT")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Select curve" })).toHaveCount(0);
});

test("keeps unfunded provider prices visible until a funded refresh can simulate", async ({
  page,
}) => {
  let funded = false;
  let sends = 0;
  await fixture(page, (comparison) => {
    if (funded && comparison.quotes[0]?.sender) return;
    comparison.recommendation_basis = "raw_amount";
    for (const quote of comparison.quotes) {
      quote.simulation_status = "not_run";
      quote.simulation_reason = quote.sender
        ? "Insufficient USDC balance. Fund your wallet and refresh to simulate this route."
        : "Connect a funded wallet to simulate this route.";
      quote.execution = null;
      quote.gas_used = null;
      quote.gas_cost_native = null;
      quote.gas_cost_usd = null;
      quote.net_value_native = null;
      quote.net_value_usd = null;
    }
  });
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method === "eth_sendTransaction") sends++;
    if (method === "eth_call")
      return (params[0] as { data: string }).data.startsWith("0x70a08231")
        ? funded
          ? "0x5f5e100"
          : "0x0"
        : `0x${"f".repeat(64)}`;
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  const card = page.locator(".quote-card");
  await page.getByRole("button", { name: "About DEX prices" }).click();
  await expect(card).not.toContainText("Connect a funded wallet");
  await page.getByRole("button", { name: "Connect wallet to simulate", exact: true }).click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await expect(card).toContainText("Insufficient USDC balance.");
  await expect(card).toContainText("Quote only");
  await expect(card).not.toContainText("Connect wallet");
  await expect(page.locator("#sell-amount")).toHaveValue("100");
  await expect(page.locator(".venue-card .amounts > strong")).toHaveText("99.98 USDT");
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);
  await expect(card.getByText(/Estimated output value after gas/)).toHaveCount(0);
  await expect(page.locator(".quote-results")).toHaveAttribute("aria-busy", "false");
  await page.locator("details.provider-list summary").click();
  await expect(page.locator("details.provider-list")).not.toContainText("Connect wallet");
  await expect(page.getByRole("article", { name: "curve" })).toContainText("Not simulated.");
  const position = () =>
    card.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top + window.scrollY, height: rect.height, width: rect.width };
    });
  const before = await position();
  const release = deferred<boolean>();
  await page.route("**/api/quote?**", async (route) => {
    await release.promise;
    await route.fallback();
  });
  funded = true;
  await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
  await expect(page.getByRole("status", { name: "Quote loading status" })).toHaveText(
    "Refreshing…"
  );
  expect(await position()).toEqual(before);
  await expect(card).toContainText("Not simulated.");
  await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);
  release.resolve(true);
  await expect(page.locator(".venue-heading > .info-control .info-popover").first()).toContainText(
    "Simulation passed. Wallet checks required."
  );
  await expect(page.getByRole("button", { name: "Execute swap" })).toBeEnabled();
  await expect(page.getByRole("article", { name: "curve" })).toContainText(
    "Simulation passed. Wallet checks required."
  );
  expect(sends).toBe(0);
});

for (const funded of [false, true]) {
  test(`exact-output refresh uses ${funded ? "one approval check and one wallet pass" : "only approval checks when unaffordable"}`, async ({
    page,
  }) => {
    await fixture(page);
    await installWallet(page, 1, SENDER, async (method, params) => {
      if (method === "eth_call")
        return (params[0] as { data: string }).data.startsWith("0x70a08231")
          ? funded
            ? "0x5f5e100"
            : "0x0"
          : `0x${"f".repeat(64)}`;
      if (method === "eth_getBalance") return "0x8ac7230489e80000";
      if (method === "eth_gasPrice") return "0x4a817c800";
      throw new Error(`Unexpected wallet method: ${method}`);
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&mode=exactOut`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
    const card = page.locator(".quote-card");
    if (funded)
      await expect(
        page.locator(".venue-heading > .info-control .info-popover").first()
      ).toContainText("Simulation passed.");
    else await expect(card).toContainText("Insufficient USDC balance.");
    await expect(page.locator(".quote-results")).toHaveAttribute("aria-busy", "false");
    const requests: URLSearchParams[] = [];
    await page.route("**/api/quote?**", async (route) => {
      requests.push(new URL(route.request().url()).searchParams);
      await route.fallback();
    });
    await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
    await expect.poll(() => requests.length).toBe(funded ? 2 : 1);
    await expect(page.locator(".quote-results")).toHaveAttribute("aria-busy", "false");
    expect(requests.map((query) => query.get("sender"))).toEqual(
      funded ? [SENDER, SENDER] : [SENDER]
    );
    expect(requests.map((query) => query.get("approvalOnly"))).toEqual(
      funded ? ["true", null] : ["true"]
    );
    if (!funded) {
      await expect(card).toContainText("Quote only");
      await expect(page.getByRole("button", { name: "Execute swap" })).toHaveCount(0);
    }
  });
}

test("slow balance reads settle without restarting their own effect", async ({ page }) => {
  let reads = 0;
  await fixture(page);
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method === "eth_call") {
      if ((params[0] as { data: string }).data.startsWith("0x70a08231")) reads++;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return "0x0";
    }
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await expect(page.getByLabel("From token balance")).toHaveText("Balance: 0 USDC");
  await expect(page.getByLabel("To token balance")).toHaveText("Balance: 0 USDT");
  await expect(page.locator(".quote-results")).toHaveAttribute("aria-busy", "false");
  expect(reads).toBe(2);
});

test("shows the automatic access-list choice and keeps swap controls in place during refresh", async ({
  page,
}) => {
  const requestStarted = deferred<boolean>();
  const release = deferred<boolean>();
  let delay = false;
  await fixture(page, async (comparison) => {
    const first = comparison.quotes.find((quote) => quote.provider === "curve");
    if (!first?.sender || !first.execution) return;
    if (delay) {
      requestStarted.resolve(true);
      await release.promise;
    }
    first.gas_used = "172000";
    first.execution.access_list = {
      entries: [{ address: first.execution.to, storageKeys: [] }],
      gas_limit: "206400",
    };
    first.access_list_comparison = {
      block_number: "26669580",
      without_access_list_gas: "180000",
      with_access_list_gas: "172000",
      generated_access_list_gas: "175000",
      variant: "trimmed",
    };
    if (comparison.quotes[0]) comparison.quotes[0].access_list_comparison = null;
  });
  await installWallet(
    page,
    1,
    SENDER,
    async (method, params) => {
      if (method === "eth_call")
        return (params[0] as { data: string }).data.startsWith("0x70a08231")
          ? "0x11e1a300"
          : `0x${"f".repeat(64)}`;
      if (method === "eth_getBalance") return "0x8ac7230489e80000";
      if (method === "eth_gasPrice") return "0x4a817c800";
      throw new Error(`Unexpected wallet method: ${method}`);
    },
    true
  );

  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const route = page.getByRole("region", { name: "Selected DEX route" });
  const swap = route.getByRole("button", { name: "Execute swap" });
  const position = () =>
    swap.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x + window.scrollX,
        y: rect.y + window.scrollY,
        width: rect.width,
        height: rect.height,
      };
    });
  await expect(swap).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: "Compare access-list gas" })).toHaveCount(0);
  const before = await position();
  delay = true;
  const requested = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/quote" && !!url.searchParams.get("sender");
  });
  await page.getByRole("button", { name: "Refresh DEX quotes" }).click();
  const request = await requested;
  expect(new URL(request.url()).searchParams.has("compareAccessLists")).toBe(false);
  await requestStarted.promise;
  expect(await position()).toEqual(before);
  release.resolve(true);

  await page.getByRole("button", { name: "About DEX prices" }).click();
  await expect(page.getByText(/8000 saved/)).toBeVisible();
  await expect(page.getByText("Access list", { exact: true })).toBeVisible();
  await page.getByText(/Provider results and failures/).click();
  await expect(page.getByRole("article", { name: "curve" })).toContainText(
    "Gas without access list 180000 · with access list 172000"
  );
  await expect(page.getByRole("article", { name: "0x" })).toContainText(
    "Access-list comparison unavailable"
  );
});
