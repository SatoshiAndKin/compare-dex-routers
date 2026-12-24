import { parseUnits } from "viem";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { expectAccordion, expectJoinedContent } from "./accordion.js";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";
import {
  FROM,
  TO,
  SENDER,
  deferred,
  type makeComparison,
} from "../packages/frontend/src/__tests__/quote-fixture.js";

function priceUsdt({ quotes }: ReturnType<typeof makeComparison>) {
  for (const quote of quotes) quote.trade_value_usd = quote.output_amount;
}

test("reviews the selected DEX route during a delayed refresh", async ({ page, isMobile }) => {
  const refresh = deferred<undefined>();
  let hold = false;
  await fixture(page, async () => {
    if (hold) await refresh.promise;
  });
  await mockCoinbase(page);
  try {
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    const link = page.getByRole("link", { name: /Review DEX route/ });
    const selected = page.getByRole("region", { name: "Selected DEX route" });
    const details = selected.getByRole("button", { name: /^Details ·/ });
    await expect(details).toHaveAttribute("aria-expanded", "false");
    hold = true;
    await page.getByRole("button", { name: "Refresh DEX quotes" }).click();
    await expect(page.getByRole("button", { name: "Refresh DEX quotes" })).toBeDisabled();
    if (isMobile) await link.tap();
    else await link.press("Enter");
    await expect(selected).toBeFocused();
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expect(selected).toBeInViewport();
    await expect(
      selected.getByRole("group", { name: "Quote from curve", exact: true })
    ).toBeVisible();
    refresh.resolve(undefined);
    await expect(page.getByRole("button", { name: "Refresh DEX quotes" })).toBeEnabled();
    await expect(details).toHaveAttribute("aria-expanded", "true");
  } finally {
    refresh.resolve(undefined);
  }
});

test("matches the Details and provider accordions when closed and open", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
  await fixture(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const details = page.locator(".quote-details");
  const providers = page.locator("details.provider-list");
  const toggle = details.getByRole("button", { name: /^Details ·/ });
  const summary = providers.locator(":scope > summary");
  const activate = (control: Locator) => (isMobile ? control.tap() : control.press("Enter"));
  const expectMatchingHeaders = async () => {
    await expectAccordion(summary, toggle);
    const first = await details.boundingBox();
    const second = await summary.boundingBox();
    expect(second?.x).toBeCloseTo((first?.x ?? 0) + 1, 0);
    expect(second?.width).toBeCloseTo((first?.width ?? 0) - 2, 0);
  };
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveText("Details · curve Quote only");
  await expect(providers).not.toHaveAttribute("open");
  await expect(page.getByRole("button", { name: "Selected route details" })).toBeVisible();
  const sections = [
    ".app-header",
    ".trade-options",
    ".amount-group",
    ".slippage-presets",
    ".swap-actions",
    ".venue-card",
    ".quote-details",
    ".provider-list",
  ];
  const positions = await page.locator(sections.join(", ")).evaluateAll((elements) =>
    elements.map((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return { top, bottom };
    })
  );
  // Side-by-side cards share a row. Measure from the bottom of the taller card.
  let row = positions[0];
  if (!row) throw new Error("Missing layout sections");
  for (const current of positions.slice(1)) {
    if (current.top === row.top) {
      row.bottom = Math.max(row.bottom, current.bottom);
    } else {
      expect(current.top - row.bottom).toBeCloseTo(8, 0);
      row = current;
    }
  }
  await expect(details).toHaveCSS("border-style", "solid");
  await expectMatchingHeaders();
  await activate(toggle);
  await activate(summary);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(providers).toHaveAttribute("open", "");
  await expectMatchingHeaders();
  await expectJoinedContent(details);
  await expectJoinedContent(providers);
  await activate(summary);
  await activate(toggle);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(details.locator(".details-content")).toBeHidden();
  await expect(providers.locator(":scope > .details-content")).toBeHidden();
});

test("keeps venue headings and adjacent icon targets compact with a long warning", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: isMobile ? 320 : 1024, height: 844 });
  await fixture(page);
  const address = "0xf939e0a03fb07f59a73314e73794be0e57ac1b4e";
  const reason = `Coinbase does not publish an unambiguous identity for crvUSD (${address}) on Ethereum.`;
  await page.route("**/api/coinbase-estimate?**", (route) =>
    route.fulfill({ json: { status: "unavailable", reason } })
  );
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);

  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const coinbase = page.getByRole("region", { name: "Coinbase Advanced estimate" });
  const warning = coinbase.getByRole("status", { name: "Coinbase quote status" });
  await expect(warning).toHaveText(reason);
  for (const [panel, label] of [
    [dex, "curve"],
    [coinbase, "Coinbase Advanced"],
  ] as const) {
    const heading = panel.getByRole("heading", { name: new RegExp(label) });
    const header = panel.locator("header");
    await expect(heading).toBeVisible();
    const title = heading.getByText(label, { exact: true });
    const lines = await title.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);

    const centers = await header.getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const icon = button.firstElementChild?.getBoundingClientRect();
        if (!icon) throw new Error("Missing heading icon");
        const box = button.getBoundingClientRect();
        return {
          x: icon.x + icon.width / 2,
          y: icon.y + icon.height / 2,
          offsetX: icon.x + icon.width / 2 - box.x - box.width / 2,
          offsetY: icon.y + icon.height / 2 - box.y - box.height / 2,
        };
      })
    );
    const panelBounds = await panel.boundingBox();
    const lastIcon = centers.at(-1);
    if (!panelBounds || !lastIcon) throw new Error("Missing rightmost heading icon");
    expect(panelBounds.x + panelBounds.width - lastIcon.x).toBeCloseTo(23, 0);
    const titleBounds = await heading.boundingBox();
    if (!titleBounds) throw new Error("Missing heading");
    for (const center of centers) {
      expect(center.offsetX).toBeCloseTo(0, 0);
      expect(center.offsetY).toBeCloseTo(0, 0);
      expect(center.y).toBeCloseTo(titleBounds.y + titleBounds.height / 2, 0);
    }
    const controls = await header.getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height };
      })
    );
    const [refresh, info] = controls;
    if (!refresh || !info) throw new Error("Expected a refresh and an info button");
    expect(controls).toHaveLength(2);
    expect(refresh).toMatchObject({ width: 44, height: 44 });
    expect(info).toEqual({ ...refresh, x: refresh.x + 44 });
    const age = header.getByRole("timer");
    const refreshButton = header.getByRole("button", { name: /Refresh/ });
    await expect(refreshButton).toHaveCSS("border-style", "solid");
    await expect(refreshButton).toHaveCSS("border-width", "1px");
    await expect(refreshButton).toHaveCSS("text-decoration-line", "none");
    await expect(header).toHaveCSS("height", "44px");
    if (panel === dex) {
      await expect(age).toBeVisible();
      expect(titleBounds.x + titleBounds.width).toBeLessThanOrEqual(refresh.x);
      await expect(heading).toHaveCSS("font-size", isMobile ? "16px" : "18px");
      expect(await age.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true
      );
    } else {
      await expect(age).toHaveCount(0);
      await expect(refreshButton.locator("svg")).toBeVisible();
      await expect(refreshButton).toHaveText("");
    }
  }
  expect(await warning.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true
  );
  const refresh = coinbase.getByRole("button", { name: "Refresh estimate" });
  // The new estimate can change the height of the DEX card above this heading.
  const position = () =>
    refresh.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const heading = button.closest("header")?.getBoundingClientRect();
      if (!heading) throw new Error("Missing quote heading");
      return [box.x - heading.x, box.y - heading.y, box.width, box.height];
    });
  const before = await position();
  await mockCoinbase(page);
  await refresh.click();
  await expect(refresh.getByRole("timer")).toHaveText(/^\d+s ago$/);
  await expect(refresh.locator("svg")).toHaveCount(0);
  expect(await position()).toEqual(before);
});

async function mockCoinbase(
  page: Page,
  afterFeeOutput?: string,
  beforeReply?: () => Promise<unknown>
) {
  await page.route("**/api/coinbase-estimate?**", async (route) => {
    await beforeReply?.();
    const now = await page.evaluate(() => Date.now());
    const fee = new URL(route.request().url()).searchParams.get("takerFeePercent");
    const output = fee === null ? "100" : (afterFeeOutput ?? String(100 - Number(fee)));
    return route.fulfill({
      json: {
        status: "ready",
        product_id: "USDT-USDC",
        side: "BUY",
        input_symbol: "USDC",
        output_symbol: "USDT",
        input_amount: "100",
        output_amount: output,
        input_amount_raw: "100000000",
        output_amount_raw: parseUnits(output, 6).toString(),
        input_decimals: 6,
        output_decimals: 6,
        fee_percent: fee,
        fee_amount: fee,
        fee_symbol: "USDC",
        as_of: new Date(now).toISOString(),
        expires_at: new Date(now + 30000).toISOString(),
        limit_only: true,
        trade_url: "https://www.coinbase.com/advanced-trade/spot/USDT-USDC",
      },
    });
  });
}

async function saveOpenFee(page: Page, fee: string) {
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByLabel("Your taker fee (%)").fill(fee);
  await settings.getByRole("button", { name: "Save fee" }).click();
  await expect(settings.getByText("Coinbase fee saved.")).toBeVisible();
  await settings.getByRole("button", { name: "Close settings" }).click();
}

test("copies the exact Coinbase market next to its direct link", async ({
  page,
  browserName,
  context,
  isMobile,
}) => {
  const useNativeClipboard = browserName === "chromium";
  if (useNativeClipboard) {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  } else {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => sessionStorage.setItem("coinbase-market", text),
        },
      });
    });
  }
  await fixture(page);
  await mockCoinbase(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);

  const panel = page.getByRole("region", { name: "Coinbase Advanced estimate" });
  const copy = panel.getByRole("button", { name: "Copy USDT-USDC" });
  const status = panel.getByRole("status", { name: "Market copy status" });
  const link = panel.getByRole("link", { name: "Open Coinbase Advanced ↗" });
  await expect(status).toHaveText("Paste in Advanced search.");
  await expect(link).toHaveAttribute(
    "href",
    "https://www.coinbase.com/advanced-trade/spot/USDT-USDC"
  );
  await copy.scrollIntoViewIfNeeded();
  const before = await copy.boundingBox();
  expect(before?.height).toBeGreaterThanOrEqual(44);
  if (isMobile) await copy.tap();
  else await copy.press("Enter");
  await expect(status).toHaveText("Copied. Paste in Advanced search.");
  expect(await copy.boundingBox()).toEqual(before);
  expect(
    await page.evaluate(
      (native) =>
        native ? navigator.clipboard.readText() : sessionStorage.getItem("coinbase-market"),
      useNativeClipboard
    )
  ).toBe("USDT-USDC");

  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new DOMException("Clipboard denied", "NotAllowedError");
        },
      },
    });
  });
  if (isMobile) await copy.tap();
  else await copy.press("Enter");
  await expect(status).toHaveText("Copy failed. Type the pair in Advanced search.");
  await expect(copy).toBeVisible();
});

async function saveFee(page: Page, fee: string) {
  await page.getByRole("button", { name: "Open settings" }).click();
  await saveOpenFee(page, fee);
}

async function expectCompactSymbol(amount: Locator) {
  const gap = await amount.evaluate((element) => {
    const value = element.firstElementChild?.getBoundingClientRect();
    const symbol = element.querySelector(".symbol-text")?.getBoundingClientRect();
    if (!value || !symbol || symbol.top >= value.bottom) throw new Error("Expected inline symbol");
    if (Math.abs(value.y + value.height / 2 - symbol.y - symbol.height / 2) > 1)
      throw new Error("Amount and symbol must align");
    return (symbol.left - value.right) / parseFloat(getComputedStyle(element).fontSize);
  });
  expect(gap).toBeGreaterThan(0);
  expect(gap).toBeLessThan(0.5);
}

test("keeps token logos and removes the gap when an image fails", async ({ page }) => {
  await fixture(page);
  const tokens = [
    {
      chainId: 1,
      address: FROM,
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      logoURI: "/usdc.svg",
    },
    {
      chainId: 1,
      address: TO,
      symbol: "USDT",
      name: "Tether",
      decimals: 6,
      logoURI: "/missing.svg",
    },
  ];
  await page.route("**/api/tokenlist", (route) =>
    route.fulfill({ json: { tokens, tokenlists: [{ name: "Default", tokens }] } })
  );
  await page.route("**/usdc.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8"/></svg>',
    })
  );
  await page.route("**/missing.svg", (route) => route.fulfill({ status: 404 }));
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const amounts = page
    .getByRole("region", { name: "DEX router quotes" })
    .locator(".amounts > strong");
  await expect(amounts.locator("img")).toHaveAttribute("hidden", "");
  await expectCompactSymbol(amounts);
  await page.getByRole("button", { name: "Exact Output" }).click();
  await expect(amounts.locator("img")).toBeVisible();

  await page.getByRole("combobox", { name: "From token" }).click();
  const usdc = page.getByRole("option", { name: /USDC/ });
  await expect(usdc.locator("img")).toBeVisible();
  await usdc.click();
  await expect(page.locator(".token-input-field").first().locator("img")).toBeVisible();

  await page.getByRole("combobox", { name: "To token" }).click();
  const usdt = page.getByRole("option", { name: /USDT/ });
  await expect(usdt.locator("img")).toHaveAttribute("hidden", "");
  await usdt.click();
  await expect(page.locator(".token-input-field").last().locator("img")).toHaveAttribute(
    "hidden",
    ""
  );
});

async function expectVenuePrices(venue: Locator) {
  const gap = await venue.locator(".amounts").evaluate((amounts) => {
    const heading = amounts.closest("section")?.querySelector("header");
    if (!heading) throw new Error("Missing venue heading");
    return amounts.getBoundingClientRect().top - heading.getBoundingClientRect().bottom;
  });
  expect(gap).toBeLessThanOrEqual(4);
  const amount = venue.locator(".amounts > strong");
  await expectCompactSymbol(amount);
  const difference = venue.locator(".price-difference");
  const rates = venue.getByRole("group", { name: /average trade price/ });
  await expect(rates.getByText("Rate", { exact: true })).toHaveCount(0);
  await expect(difference).toHaveCSS("text-align", "center");
  await expect(amount).toHaveCSS("justify-content", "center");
  await expect(difference).toHaveCSS("font-size", "13px");
  const [card, total, comparison, prices] = await Promise.all(
    [venue, amount, difference, rates].map((element) => element.boundingBox())
  );
  if (!card || !total || !comparison || !prices) throw new Error("Missing venue prices");
  for (const row of [total, comparison]) {
    expect(row.x + row.width / 2).toBeCloseTo(card.x + card.width / 2, 0);
  }
  expect(comparison.y - total.y - total.height).toBeLessThanOrEqual(12);
  expect(prices.y).toBeGreaterThanOrEqual(comparison.y + comparison.height);
}

test("shows a fee-adjusted Coinbase estimate without changing the selected DEX", async ({
  page,
}) => {
  await fixture(page, priceUsdt);
  await mockCoinbase(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  const panel = page.getByRole("region", { name: "Coinbase Advanced estimate" });
  const feeButton = panel.getByRole("button", { name: /Before trading fees|Assumed fee/ });
  await expect(feeButton).toHaveText("Assumed fee 0.9%");
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  await expect(panel.getByRole("heading", { level: 3 })).toHaveText("Coinbase Advanced");
  await expect(dex.getByRole("heading", { level: 3 })).toContainText("curve");
  await expect(dex.getByRole("img", { name: "Potential better quoted price" })).toBeVisible();
  await expect(dex.getByRole("button", { name: "Connect wallet for gas estimates" })).toBeEnabled();
  await expect(panel.getByText("Mobile trading not verified")).toBeHidden();
  await expect(dex.locator(".amounts > strong")).toHaveText("99.98 USDT");
  await expect(panel.locator(".amounts > strong")).toHaveText("99.1 USDT");
  await expect(panel.getByText("0.88% ($0.88) less value", { exact: true })).toBeVisible();
  await expect(dex.getByText("0.03% ($0.03) more value vs 0x", { exact: true })).toBeVisible();
  await expect(dex).toBeInViewport({ ratio: 1 });
  const size = await page
    .locator("#sell-amount")
    .evaluate((input) => getComputedStyle(input).fontSize);
  await expect(dex.locator(".amounts > strong")).toHaveCSS("font-size", size);
  const rates = await dex.locator(".quote-rates").boundingBox();
  const review = await dex.getByRole("link", { name: /Review DEX route/ }).boundingBox();
  if (!rates || !review) throw new Error("Missing rates or review button");
  expect(review.y - rates.y - rates.height).toBeCloseTo(8, 0);
  const boxes = await page.locator(".venue-card").evaluateAll((cards) =>
    cards.map((card) => {
      const rect = card.getBoundingClientRect();
      const style = getComputedStyle(card);
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        border: style.borderWidth,
        padding: style.padding,
      };
    })
  );
  expect(boxes).toHaveLength(2);
  expect(boxes[0]?.border).toBe("1px");
  expect(boxes[0]?.border).toBe(boxes[1]?.border);
  expect(boxes[0]?.padding).toBe(boxes[1]?.padding);
  expect(boxes[0]?.width).toBeCloseTo(boxes[1]?.width ?? 0, 0);
  const viewport = page.viewportSize();
  const [dexBox, coinbaseBox] = boxes;
  if (!viewport || !dexBox || !coinbaseBox) throw new Error("Missing comparison layout");
  if (viewport.width >= 390) {
    await expect(page.locator(".chain-button")).toHaveCSS("height", "44px");
  }
  if (viewport.width >= 600) expect(dexBox.y).toBe(coinbaseBox.y);
  else expect(coinbaseBox.y).toBeGreaterThan(dexBox.y);
  for (const venue of [dex, panel]) {
    await expectVenuePrices(venue);
  }
  await expect(panel.getByRole("status", { name: "Coinbase quote status" })).toContainText(
    "Limit only"
  );
  const info = panel.getByRole("button", { name: "About the Coinbase estimate" });
  if (viewport.width >= 600) await info.hover();
  else await info.tap();
  await expect(panel.getByText("Mobile trading not verified")).toBeVisible();
  await expect(panel.getByText(/This market accepts limit orders only/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByText("Mobile trading not verified")).toBeHidden();
  const feePosition = () =>
    feeButton.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y + window.scrollY, width: box.width, height: box.height };
    });
  const beforeFee = await feePosition();
  if (viewport.width >= 600) await feeButton.press("Enter");
  else await feeButton.tap();
  const feeInput = page.getByRole("dialog").getByLabel("Your taker fee (%)");
  await expect(feeInput).toBeFocused();
  await expect(feeInput).toHaveValue("0.9");
  await saveOpenFee(page, "0.04");
  await expect(feeButton).toHaveText("Assumed fee 0.04%");
  await expect(feeButton).toBeFocused();
  expect(await feePosition()).toEqual(beforeFee);
  await expect(dex.getByRole("img", { name: "Better quoted price" })).toHaveText("⭐");
  await expect(panel.getByRole("img", { name: "Better quoted price" })).toHaveCount(0);
  await expect(panel.getByText("0.02% ($0.02) less value", { exact: true })).toBeVisible();
  await expect(
    dex.getByText("0.02% ($0.02) more value vs Coinbase", { exact: true })
  ).toBeVisible();
  await expect(dex.getByText(/less value/)).toHaveCount(0);
  const link = panel.getByRole("link", { name: "Open Coinbase Advanced ↗" });
  await expect(link).toHaveAttribute(
    "href",
    "https://www.coinbase.com/advanced-trade/spot/USDT-USDC"
  );
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(panel.getByRole("button", { name: /swap|approve/i })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
  await page.reload();
  await expect(feeButton).toHaveText("Assumed fee 0.04%");
  await expect(panel.getByRole("textbox")).toHaveCount(0);
  await expect(panel.getByRole("group", { name: "Coinbase average trade price" })).toContainText(
    "1 USDC = 0.9996 USDT"
  );
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(page.getByRole("dialog").getByLabel("Your taker fee (%)")).toHaveValue("0.04");
  await page.getByRole("button", { name: "Close settings" }).click();
  await feeButton.click();
  await expect(page.getByRole("dialog").getByLabel("Your taker fee (%)")).toBeFocused();
  await expect(page.getByRole("dialog").getByLabel("Your taker fee (%)")).toHaveValue("0.04");
  await page.keyboard.press("Escape");
  await expect(feeButton).toBeFocused();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: test.info().outputPath("venue-dex-better.png"), fullPage: true });
});

test("highlights Coinbase when its fee-adjusted quote beats every DEX price", async ({ page }) => {
  await fixture(page);
  await mockCoinbase(page, "101");
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  await saveFee(page, "0.1");
  const panel = page.getByRole("region", { name: "Coinbase Advanced estimate" });
  await expect(panel.getByRole("img", { name: "Better quoted price" })).toHaveText("⭐");
  await expect(panel.getByText("Mobile trading not verified")).toBeHidden();
  await expect(
    page
      .getByRole("region", { name: "DEX router quotes" })
      .getByRole("img", { name: "Better quoted price" })
  ).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath("venue-coinbase-better.png"),
    fullPage: true,
  });
});

test("keeps the best trade starred during refresh and moves the star to the new winner", async ({
  page,
}) => {
  const dexPending = deferred<undefined>();
  const coinbasePending = deferred<undefined>();
  let refreshingDex = false;
  await fixture(page, async (comparison) => {
    if (refreshingDex) await dexPending.promise;
    const [electric, relay] = comparison.quotes;
    if (!electric || !relay) throw new Error("Missing fixture quotes");
    electric.provider = "Flashprofits HiGHS";
    electric.trade_value_usd = electric.output_amount;
    relay.provider = "relay";
    relay.output_amount = "100.13";
    relay.trade_value_usd = relay.output_amount;
    relay.output_amount_raw = "100130000";
  });
  await mockCoinbase(page, "101");
  try {
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    const coinbase = page.getByRole("region", { name: "Coinbase Advanced estimate" });
    const dex = page.getByRole("region", { name: "DEX router quotes" });
    const coinbaseStar = coinbase.getByRole("img", { name: "Better quoted price" });
    const dexStar = dex.getByRole("img", { name: "Potential better quoted price" });
    await expect(coinbaseStar).toBeVisible();
    const expectStarBeforeName = async (star: Locator, name: Locator) => {
      const [icon, title] = await Promise.all([star.boundingBox(), name.boundingBox()]);
      if (!icon || !title) throw new Error("Missing winner heading");
      expect(icon.x + icon.width).toBeLessThanOrEqual(title.x);
      expect(icon.y + icon.height / 2).toBeCloseTo(title.y + title.height / 2, 0);
    };
    await expectStarBeforeName(
      coinbaseStar,
      coinbase.getByText("Coinbase Advanced", { exact: true })
    );

    const review = dex.getByRole("link", { name: /Review DEX route/ });
    const reviewTop = () =>
      review.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const before = await reviewTop();
    refreshingDex = true;
    const refreshDex = dex.getByRole("button", { name: "Refresh DEX quotes" });
    await refreshDex.click();
    await expect(refreshDex).toBeDisabled();
    await expect(coinbaseStar).toBeVisible();

    await mockCoinbase(page, "98", () => coinbasePending.promise);
    const refreshCoinbase = coinbase.getByRole("button", { name: "Refresh estimate" });
    await refreshCoinbase.click();
    await expect(refreshCoinbase).toBeDisabled();
    await expect(coinbaseStar).toBeVisible();
    expect(await reviewTop()).toBe(before);
    coinbasePending.resolve(undefined);
    await expect(dexStar).toBeVisible();
    await expectStarBeforeName(dexStar, dex.getByText("relay", { exact: true }));
    await expect(coinbaseStar).toHaveCount(0);
    await expect(dex.getByRole("heading", { name: /relay/ })).toBeVisible();
    const summary = dex.getByText("0.18% ($0.18) more value vs Flashprofits HiGHS", {
      exact: true,
    });
    await expect(summary).toBeVisible();
    await expect(summary).toHaveCSS("text-align", "center");
    expect(await reviewTop()).toBe(before);
    dexPending.resolve(undefined);
    await expect(refreshDex).toBeEnabled();
    await expect(dexStar).toBeVisible();
    await expect(summary).toBeVisible();
    expect(await reviewTop()).toBe(before);
  } finally {
    coinbasePending.resolve(undefined);
    dexPending.resolve(undefined);
  }
});

test("uses gas to rank the working DEX routes against Coinbase", async ({ page, isMobile }) => {
  let includeGas = false;
  await fixture(page, (comparison) => {
    const [route, curve] = comparison.quotes;
    if (!route?.sender || !curve || !includeGas) return;
    comparison.gas_adjusted_rate = {
      native_raw_per_token: "500000000000000",
      native_decimals: 18,
      token_decimals: 6,
    };
    route.gas_cost_native = "0.00002";
    curve.gas_cost_native = "0.00004";
    comparison.quotes.push({
      ...route,
      provider: "reverted",
      output_amount: "1000",
      output_amount_raw: "1000000000",
      simulation_status: "failed",
      simulation_reason: "execution reverted",
      execution: null,
    });
  });
  await mockCoinbase(page, "99.96");
  await installWallet(page, 1, SENDER, async (method, args) => {
    if (method === "eth_call")
      return (args[0] as { data: string }).data.startsWith("0x70a08231")
        ? "0x5f5e100"
        : `0x${"f".repeat(64)}`;
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  await expect(dex.getByRole("img", { name: "Potential better quoted price" })).toBeVisible();
  const gasInfo = dex.getByRole("button", { name: "About DEX prices" });
  const connectForGas = dex.getByText("Connect your wallet to get gas estimates when available.");
  await gasInfo.press("Enter");
  await expect(dex.getByText("DEX comparison excludes gas", { exact: true })).toBeVisible();
  await expect(connectForGas).toBeVisible();
  await page.keyboard.press("Escape");
  const connect = dex.getByRole("button", { name: "Connect wallet for gas estimates" });
  await expect(connect).toHaveText("Connect wallet for gas");
  if (isMobile) await connect.tap();
  else await connect.press("Enter");
  const picker = page.getByRole("dialog", { name: "Select wallet provider" });
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Close wallet menu" }).click();
  await expect(connect).toBeFocused();
  await connect.click();
  await picker.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await expect(connect).toHaveCount(0);
  const retry = dex.getByRole("button", { name: "Refresh quotes for gas estimates" });
  await expect(retry).toBeEnabled();
  includeGas = true;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Execute swap" })).toBeEnabled();
  await saveFee(page, "0.1");
  const panel = page.getByRole("region", { name: "Coinbase Advanced estimate" });
  await expect(panel.getByRole("img", { name: "Better quoted price" })).toHaveText("⭐");
  await expect(dex.getByText("≈ 99.91 USDT")).toBeVisible();
  await gasInfo.press("Enter");
  await expect(
    dex.getByText("DEX comparison includes gas where available", { exact: true })
  ).toBeVisible();
  await expect(connectForGas).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Quote from 0x", exact: true })).toBeVisible();
});

test("keeps comparing the older DEX quote when Coinbase refreshes during approval", async ({
  page,
}) => {
  await page.clock.install();
  await fixture(page);
  const estimateRefresh = deferred<undefined>();
  let holdEstimate = false;
  await mockCoinbase(page, "99.9", async () => {
    if (holdEstimate) await estimateRefresh.promise;
  });
  const release = deferred<string>();
  let waiting = false;
  let approved = false;
  let dexRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/quote?")) dexRequests++;
  });
  await installWallet(page, 1, SENDER, async (method, args) => {
    if (method === "eth_call")
      return (args[0] as { data: string }).data.startsWith("0x70a08231")
        ? "0x5f5e100"
        : approved
          ? `0x${"f".repeat(64)}`
          : "0x0";
    if (method === "eth_getBalance") return "0x8ac7230489e80000";
    if (method === "eth_gasPrice") return "0x4a817c800";
    if (method === "eth_estimateGas") return "0x1d4c0";
    if (method === "eth_sendTransaction") {
      waiting = true;
      const hash = await release.promise;
      approved = true;
      return hash;
    }
    if (method === "eth_getTransactionReceipt") return { status: "0x1" };
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  try {
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
    await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
    await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
    const panel = page.getByRole("region", { name: "Coinbase Advanced estimate" });
    await saveFee(page, "0.1");
    await page.getByRole("button", { name: "Approve token spending" }).click();
    await expect.poll(() => waiting).toBe(true);
    const dex = page.getByRole("region", { name: "DEX router quotes" });
    await expect(dex.getByRole("button", { name: "Refresh DEX quotes" })).toBeDisabled();
    await expect(dex.getByRole("timer", { name: "DEX quote age" })).toHaveText(/^\d+s ago$/);
    await expect(panel.getByRole("timer", { name: "Coinbase estimate age" })).toHaveText(
      /^\d+s ago$/
    );
    await expect(dex.getByRole("img", { name: "Better quoted price" })).toHaveText("⭐");
    const before = dexRequests;
    const refresh = panel.getByRole("button", { name: "Refresh estimate" });
    const tradeLink = panel.getByRole("link", { name: "Open Coinbase Advanced ↗" });
    const position = () =>
      page
        .locator(".quote-card")
        .or(panel)
        .or(refresh)
        .or(tradeLink)
        .evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect();
            return {
              top: box.top + window.scrollY,
              left: box.left,
              width: box.width,
              height: box.height,
            };
          })
        );
    const beforeExpiry = await position();
    await page.clock.runFor(61_000);
    await expect(dex.getByText("Older quote", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("Older estimate · Limit only")).toBeVisible();
    expect(await position()).toEqual(beforeExpiry);
    holdEstimate = true;
    await refresh.click();
    await expect(refresh).toBeDisabled();
    expect(await position()).toEqual(beforeExpiry);
    await expect(panel.getByRole("status", { name: "Coinbase quote status" })).toHaveText(
      "Refreshing…"
    );
    await expect(tradeLink).toBeVisible();
    estimateRefresh.resolve(undefined);
    await expect(refresh).toBeEnabled();
    await expect(panel.getByText("Older estimate · Limit only")).toHaveCount(0);
    await expect(dex.getByText("Older quote", { exact: true })).toHaveCount(0);
    await expect(dex.getByRole("img", { name: "Better quoted price" })).toHaveText("⭐");
    expect(dexRequests).toBe(before);
    expect(await position()).toEqual(beforeExpiry);
  } finally {
    estimateRefresh.resolve(undefined);
    release.resolve(`0x${"1".repeat(64)}`);
  }
});

test("ages both prices and only updates them on request", async ({ page }) => {
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start.getTime() + 60_000);
  await fixture(page, priceUsdt);
  await mockCoinbase(page);
  let quoteRequests = 0;
  let estimateRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/quote?")) quoteRequests++;
    if (request.url().includes("/api/coinbase-estimate?")) estimateRequests++;
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&slippageBps=50`);
  // The form schedules its debounce after the mocked config and token metadata arrive.
  await expect(page.getByRole("button", { name: "Comparing…", exact: true })).toBeVisible();
  await page.clock.runFor(1_000);
  const panel = page.getByRole("region", { name: "Coinbase Advanced estimate" });
  const refresh = panel.getByRole("button", { name: "Refresh estimate" });
  const timer = refresh.getByRole("timer", { name: "Coinbase estimate age" });
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const dexRefresh = dex.locator("header").getByRole("button", { name: "Refresh DEX quotes" });
  const dexTimer = dexRefresh.getByRole("timer", { name: "DEX quote age" });
  const dexLead = dex.getByText("0.03% ($0.03) more value vs 0x", { exact: true });
  const rates = panel.getByRole("group", { name: "Coinbase average trade price" });
  await expect(rates).toContainText("1 USDC = 0.991 USDT");
  await expect(dexLead).toBeVisible();
  await expect(timer).toHaveText("0s ago");
  await expect(dexTimer).toHaveText("0s ago");
  for (const button of [refresh, dexRefresh]) {
    await expect(button).toHaveText("0s ago");
    await expect(button.locator("svg")).toHaveCount(0);
    expect(await button.innerText()).toBe("0s\nago");
  }
  const positions = () =>
    Promise.all(
      [
        panel,
        refresh,
        dexRefresh,
        dex.getByRole("button", { name: "Connect wallet for gas estimates" }),
        dexTimer,
        timer,
        panel.getByRole("button", { name: "Copy USDT-USDC" }),
        panel.getByRole("link", { name: "Open Coinbase Advanced ↗" }),
        page.locator(".quote-card"),
      ].map((locator) =>
        locator.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y: y + window.scrollY, width, height };
        })
      )
    );
  const before = await positions();
  await page.clock.runFor(61_000);
  await expect(timer).toHaveText("1:01 ago");
  await expect(dexTimer).toHaveText("1:01 ago");
  const olderDex = dex.getByText("Older quote", { exact: true });
  const olderCoinbase = panel.getByText("Older estimate · Limit only");
  await expect(olderDex).toHaveCount(0);
  await expect(olderCoinbase).toBeVisible();
  await expect(dexLead).toBeVisible();
  await expect(rates).toContainText("1 USDC = 0.991 USDT");
  expect(quoteRequests).toBe(1);
  expect(estimateRequests).toBe(1);
  expect(await positions()).toEqual(before);
  const pending = deferred<undefined>();
  try {
    await mockCoinbase(page, "99.099999", () => pending.promise);
    await refresh.click();
    await expect(refresh).toBeDisabled();
    await expect(timer).toHaveText("1:01 ago");
    await expect(dexLead).toBeVisible();
    await expect(rates).toContainText("1 USDC = 0.991 USDT");
    expect(await positions()).toEqual(before);
    pending.resolve(undefined);
    await expect(panel).toContainText("99.099999 USDT");
    await expect(timer).toHaveText("0s ago");
    await expect(olderCoinbase).toHaveCount(0);
    await expect(olderDex).toHaveCount(0);
    await expect(dexLead).toBeVisible();
    expect(quoteRequests).toBe(1);
    expect(estimateRequests).toBe(2);
    expect(await positions()).toEqual(before);
    await dexRefresh.click();
    await expect(dexTimer).toHaveText("0s ago");
    await expect(olderDex).toHaveCount(0);
    expect(quoteRequests).toBe(2);
    expect(estimateRequests).toBe(2);
  } finally {
    pending.resolve(undefined);
  }
});
