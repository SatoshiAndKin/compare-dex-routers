import { test, expect, type Locator, type Page } from "@playwright/test";
import { fixture } from "./fixtures.js";
import { deferred, FROM, TO } from "../packages/frontend/src/__tests__/quote-fixture.js";

const CRV = "0xD533a949740bb3306d119CC777fa900bA034cd52";
const CRVUSD = "0xf939e0a03fb07f59a73314e73794be0e57ac1b4e";
const amount = "4161.636507410085088097";
const output = "1454.297535508463832644";
const sellSymbol = "WRAPPED-LONG-STAKE-CRV";
const buySymbol = "VAULT-LONG-STAKE-crvUSD";

async function expectFocusWithin(field: Locator, frame: string, indicator?: string): Promise<void> {
  await field.focus();
  await expect(field).toBeFocused();
  const measurement = await field.evaluate(
    (element, { frame, indicator }) => {
      const container = element.closest(frame);
      const ring = indicator ? element.closest(indicator) : element;
      if (!container || !ring) throw new Error("Missing input container or focus indicator");
      const style = getComputedStyle(ring);
      const outline = parseFloat(style.outlineWidth);
      const outset = Math.max(0, outline + parseFloat(style.outlineOffset));
      const bounds = container.getBoundingClientRect();
      const input = element.getBoundingClientRect();
      const focus = ring.getBoundingClientRect();
      return {
        visible: outline > 0 && style.outlineStyle !== "none",
        left: Math.min(input.left, focus.left - outset) - bounds.left,
        right: bounds.right - Math.max(input.right, focus.right + outset),
        top: Math.min(input.top, focus.top - outset) - bounds.top,
        bottom: bounds.bottom - Math.max(input.bottom, focus.bottom + outset),
      };
    },
    { frame, indicator }
  );
  expect.soft(measurement.visible, `${field} retains a focus indicator`).toBe(true);
  expect
    .soft(
      Math.min(measurement.left, measurement.right, measurement.top, measurement.bottom),
      `${field} fits inside ${frame}`
    )
    .toBeGreaterThanOrEqual(0);
}

test("contains focused inputs in the trade form, dropdown, and settings", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await fixture(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=1`);

  const checkInset = async (field: Locator) => {
    const gap = await field.evaluate((input) => {
      const panel = input.closest(".amount-group");
      if (!panel) throw new Error("Missing amount panel");
      const style = getComputedStyle(panel);
      const inset = parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
      return input.getBoundingClientRect().left - panel.getBoundingClientRect().left - inset;
    });
    expect(gap).toBeCloseTo(0, 0);
    await expectFocusWithin(field, ".amount-group");
  };
  const modes = page.getByRole("group", { name: "Trade mode" });
  const input = modes.getByRole("button", { name: "Exact Input" });
  const output = modes.getByRole("button", { name: "Exact Output" });
  await expect(input).toHaveAttribute("aria-pressed", "true");
  const left = await input.boundingBox();
  const right = await output.boundingBox();
  if (!left || !right) throw new Error("Missing trade mode buttons");
  expect(left.x + left.width).toBeCloseTo(right.x, 1);
  expect(left.height).toBeGreaterThanOrEqual(44);
  expect(right.height).toBe(left.height);
  await expectFocusWithin(output, ".mode-toggle-row");
  await checkInset(page.locator("#sell-amount"));
  await output.click();
  await expect(input).toHaveAttribute("aria-pressed", "false");
  await expect(output).toHaveAttribute("aria-pressed", "true");
  await checkInset(page.locator("#receive-amount"));
  await input.click();
  for (const name of ["From token", "To token"]) {
    await expectFocusWithin(
      page.getByRole("combobox", { name }),
      ".amount-group",
      ".token-input-field"
    );
    await page.keyboard.press("Escape");
  }

  await page.getByRole("button", { name: "Ethereum", exact: true }).click();
  await expectFocusWithin(page.getByRole("combobox", { name: "Search chains" }), ".dropdown-panel");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Edit slippage" }).click();
  await expectFocusWithin(
    page.getByRole("spinbutton", { name: "Custom slippage in basis points" }),
    ".slippage-custom"
  );
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Open settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  for (const name of [
    "DeFiLlama warning threshold (%)",
    "Your taker fee (%)",
    "Token list URL",
    "Ignore list URL",
  ]) {
    await expectFocusWithin(dialog.getByRole("textbox", { name }), ".add-list-row");
  }
  await expectFocusWithin(
    dialog.getByRole("textbox", { name: /Block explorer for/ }),
    ".explorer-controls"
  );
});

test("refreshes the Ethereum quote when the wallet reservation setting changes", async ({
  page,
}) => {
  await fixture(page);
  const quote = (enabled: boolean) =>
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/quote" &&
        url.searchParams.get("reserveAtoms") === (enabled ? "true" : null)
      );
    });
  const initial = quote(false);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&mode=exactOut`);
  await initial;
  const open = page.getByRole("button", { name: "Open settings" });
  const close = page.getByRole("button", { name: "Close settings" });
  const toggle = page.getByRole("checkbox", {
    name: "Keep one token unit in the Flashprofits account",
  });
  await open.click();
  await expect(toggle).not.toBeChecked();
  const enabled = quote(true);
  await toggle.check();
  await close.click();
  await enabled;
  await open.click();
  await expect(toggle).toBeChecked();
  const disabled = quote(false);
  await toggle.uncheck();
  await close.click();
  await disabled;
});

test("slides the router preference switch without moving its label", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: isMobile ? "dark" : "light" });
  await fixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Open settings" }).click();

  const name = "Skip routers that keep positive slippage";
  const toggle = page.getByRole("checkbox", { name });
  const label = page.getByText(name, { exact: true });
  const track = page.locator(".tokenlist-switch-track").and(toggle.locator("+ span"));
  const thumbStyle = (property: string) =>
    track.evaluate(
      (element, key) => getComputedStyle(element, "::after").getPropertyValue(key),
      property
    );

  await expect(toggle).not.toBeChecked();
  await expect(track).toHaveCSS("border-radius", "999px");
  expect(await thumbStyle("border-radius")).toBe("50%");
  const offPosition = await thumbStyle("translate");
  const offColor = await track.evaluate((element) => getComputedStyle(element).backgroundColor);
  const labelBounds = await label.boundingBox();
  const labelWeight = await label.evaluate((element) => getComputedStyle(element).fontWeight);

  const activate = () => (isMobile ? toggle.tap() : toggle.press("Space"));
  await activate();
  await expect(toggle).toBeChecked();
  await expect.poll(() => thumbStyle("translate")).toBe("20px");
  await expect(track).not.toHaveCSS("background-color", offColor);
  await expect(label).toHaveCSS("font-weight", labelWeight);
  expect(await label.boundingBox()).toEqual(labelBounds);

  await activate();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => thumbStyle("translate")).toBe(offPosition);
});

test("keeps the Flashprofits list status below its toggle during a failed refresh", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await fixture(page);
  const finishRefresh = deferred<boolean>();
  const refreshStarted = deferred<boolean>();
  let failRefresh = false;
  await page.route("**/api/allowed-tokenlist.json", async (route) => {
    if (!failRefresh) return route.fulfill({ json: { tokens: [] } });
    refreshStarted.resolve(true);
    await finishRefresh.promise;
    return route.fulfill({ status: 503, json: { code: "TOKENLIST_UNAVAILABLE" } });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Open settings" }).click();
  const toggle = page.getByRole("checkbox", { name: "Flashprofits allowed token list" });
  const row = page.locator(".tokenlist-entry").filter({ has: toggle });
  await expect(row.getByText("0 tokens")).toBeVisible();
  const rows = page.locator(".tokenlist-entry");
  expect(await rows.count()).toBeGreaterThanOrEqual(3);
  for (const entry of await rows.all()) {
    await expect(entry).toHaveCSS("border-top-width", "1px");
    await expect(entry.locator(".tokenlist-switch-track")).toHaveCSS("width", "44px");
    await expect(entry.locator(".tokenlist-switch-track")).toHaveCSS("height", "24px");
    await expect(entry.getByRole("checkbox")).toHaveCSS("height", "44px");
  }
  await toggle.scrollIntoViewIfNeeded();

  const position = () =>
    toggle.evaluate((element) => {
      if (!(element instanceof HTMLInputElement)) throw new Error("Missing Flashprofits toggle");
      return [element.offsetLeft, element.offsetTop];
    });
  const before = await position();
  failRefresh = true;
  try {
    await page.getByRole("button", { name: "Refresh token lists" }).click();
    await refreshStarted.promise;
    await expect(row.getByText("0 tokens")).toBeVisible();
    expect(await position()).toEqual(before);
  } finally {
    finishRefresh.resolve(true);
  }

  await expect(row.getByRole("status")).toHaveText("List unavailable.");
  expect(await position()).toEqual(before);
  const label = await row.locator("label").boundingBox();
  const status = await row.getByRole("status").boundingBox();
  const bounds = await row.boundingBox();
  if (!label || !status || !bounds) throw new Error("Missing Flashprofits list row");
  expect(status.y).toBeGreaterThanOrEqual(label.y + label.height);
  expect(label.x + label.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(status.x + status.width).toBeLessThanOrEqual(bounds.x + bounds.width);
});

for (const mode of ["exactIn", "exactOut"] as const) {
  test(`shows loading in the venue for the computed ${mode} amount after an edit`, async ({
    page,
  }) => {
    const nextQuote = deferred<boolean>();
    await fixture(page, async ({ quotes }) => {
      const isEditedAmount = quotes[0]?.amount === "200";
      if (isEditedAmount) await nextQuote.promise;
      for (const quote of quotes) {
        const computedAmount = isEditedAmount ? "198" : "99";
        if (mode === "exactIn") {
          quote.output_amount = computedAmount;
          quote.output_amount_raw = `${computedAmount}000000`;
        } else {
          quote.input_amount = computedAmount;
          quote.input_amount_raw = `${computedAmount}000000`;
        }
      }
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100&mode=${mode}`);
    const sell = page.locator("#sell-amount");
    const receive = page.locator("#receive-amount");
    const exact = mode === "exactIn" ? sell : receive;
    const computed = page.locator(".venue-card .amounts > strong");
    const swap = page.getByRole("button", { name: "Swap tokens" });
    await expect(computed).toContainText("99");
    await expect(page.locator(".amount-group input.amount-input")).toHaveCount(1);
    const positions = () => Promise.all([exact.boundingBox(), swap.boundingBox()]);
    const before = await positions();

    try {
      await exact.fill("200");
      await expect(computed).toHaveCount(0);
      await expect(page.getByRole("status", { name: "Quote loading status" })).toContainText(
        "Refreshing"
      );
      await expect(exact).toHaveValue("200");
      expect(await positions()).toEqual(before);
    } finally {
      nextQuote.resolve(true);
    }

    await expect(computed).toContainText("198");
    expect(await positions()).toEqual(before);
  });
}

test("automatically compares a new CRV selection and shows loading", async ({ page, isMobile }) => {
  const quoteReady = deferred<boolean>();
  const tokens = [
    { chainId: 1, address: FROM, symbol: "USDC", name: "USD Coin", decimals: 6 },
    { chainId: 1, address: TO, symbol: "USDT", name: "Tether USD", decimals: 6 },
    { chainId: 1, address: CRV, symbol: "CRV", name: "Curve", decimals: 18 },
  ];
  await fixture(page, async ({ quotes }) => {
    if (quotes[0]?.to.toLowerCase() !== CRV.toLowerCase()) return;
    await quoteReady.promise;
    for (const quote of quotes) {
      quote.to_symbol = "CRV";
      quote.output_amount = "234.56";
      quote.output_amount_raw = "234560000000000000000";
    }
  });
  await page.route("**/api/tokenlist", (route) =>
    route.fulfill({ json: { tokens, tokenlists: [{ name: "Default", tokens }] } })
  );
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const sell = page.locator("#sell-amount");
  const buy = page.locator(".venue-card .amounts > strong");
  await expect(buy).toHaveText("99.98 USDT");
  const positions = () =>
    page.locator("#sell-amount, #receive-amount, .swap-tokens").evaluateAll((elements) =>
      elements.map((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return [left, top + window.scrollY, width, height];
      })
    );
  const before = await positions();

  try {
    await page.getByRole("combobox", { name: "To token" }).fill("CRV");
    await expect(buy).toHaveCount(0);
    const option = page.getByRole("option").filter({ hasText: CRV });
    if (isMobile) await option.tap();
    else await option.click();
    await expect(buy).toHaveCount(0);
    await expect(sell).toHaveValue("100");
    expect(await positions()).toEqual(before);
  } finally {
    quoteReady.resolve(true);
  }

  await expect(buy).toHaveText("234.56 CRV");
  expect(await positions()).toEqual(before);
});

test("uses the DEX block timestamp and falls back to the request time", async ({ page }) => {
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start.getTime() + 60_000);
  const release = deferred<boolean>();
  let blockAvailable = true;
  await fixture(page, async ({ quotes }) => {
    if (!blockAvailable) await release.promise;
    for (const quote of quotes) {
      // The higher-priced Curve route has an older pricing block than 0x.
      if (!blockAvailable) {
        quote.quote_block = undefined;
        if (quote.provider === "0x") {
          quote.output_amount = "101";
          quote.output_amount_raw = "101000000";
        }
      } else
        quote.quote_block = {
          number: quote.provider === "curve" ? "123" : "124",
          timestamp: Math.floor(start.getTime() / 1000) + (quote.provider === "curve" ? 45 : 60),
          source: "provider",
        };
    }
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  await expect(page.getByRole("button", { name: "Comparing…" })).toBeVisible();
  await page.clock.runFor(1_000);

  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const timer = dex.getByRole("timer", { name: "DEX quote age" });
  const refresh = dex.getByRole("button", { name: "Refresh DEX quotes" });
  await expect(timer).toHaveText(/^1[56]s ago$/);
  const heading = dex.getByRole("heading");
  await expect(heading).toContainText("curve");
  await page.locator("details.provider-list summary").click();
  await page.getByRole("button", { name: "Select 0x" }).click();
  await expect(heading).toHaveText("0x");
  await expect(timer).toHaveText(/^[01]s ago$/);
  await expect(dex.locator(".amounts > strong")).toHaveText("99.95 USDT");
  await expect(dex.getByRole("button", { name: "Copy buy amount" })).toBeEnabled();
  await expect(
    page.getByRole("article", { name: "curve" }).locator(".provider-amounts")
  ).toContainText("99.98 USDT");
  await expect(page.getByRole("article", { name: "0x" }).locator(".provider-amounts")).toHaveCount(
    0
  );
  await dex.getByRole("button", { name: "About DEX prices" }).click();
  await expect(dex.getByText("Quote age uses pricing block 124.")).toBeVisible();
  await page.keyboard.press("Escape");
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(timer).toHaveText(/^1[56]s ago$/);

  blockAvailable = false;
  try {
    const requested = page.waitForRequest((request) => request.url().includes("/api/quote?"));
    await refresh.click();
    await requested;
    await expect(heading).toContainText("curve");
    await page.clock.runFor(7_000);
  } finally {
    release.resolve(true);
  }
  await expect(refresh).toBeEnabled();
  await expect(timer).toHaveText("7s ago");
  await expect(heading).toContainText("0x");
  await dex.getByRole("button", { name: "About DEX prices" }).press("Enter");
  await expect(dex.getByText(/Quote age uses the request time/)).toBeVisible();
});

async function expectRightAlignedIcons(page: Page, rightEdge: number) {
  const actions = page.locator(".header-actions > :is(button, a)");
  await expect(actions).toHaveCount(3);
  for (const action of await actions.all()) {
    const offset = await action.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(button);
      const icon =
        button.querySelector("svg")?.getBoundingClientRect() ?? text.getBoundingClientRect();
      return icon.x + icon.width / 2 - box.x - box.width / 2;
    });
    expect(offset).toBeCloseTo(0, 0);
  }
  for (const icon of [
    page.locator(".settings-btn"),
    page.locator(".chain-button .disclosure-chevron"),
    page.locator(".amount-group .amount-copy svg"),
  ]) {
    const bounds = await icon.boundingBox();
    if (!bounds) throw new Error("Missing right-aligned icon");
    expect(rightEdge - bounds.x - bounds.width / 2).toBeCloseTo(23, 0);
  }
}

test("keeps precise input and output together through metadata and quote loading", async ({
  page,
  context,
  browserName,
  hasTouch,
}, info) => {
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  } else {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => sessionStorage.setItem("copied-amount", text),
        },
      });
    });
  }
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The responsive layout check requires a viewport");
  if (viewport.width < 600) await page.setViewportSize({ width: 320, height: viewport.height });
  const metadata = deferred<boolean>();
  const quote = deferred<boolean>();
  await fixture(page, (comparison) => {
    for (const quote of comparison.quotes) {
      quote.from_symbol = sellSymbol;
      quote.to_symbol = buySymbol;
      quote.input_amount = amount;
      quote.output_amount = output;
      quote.input_amount_raw = "4161636507410085088097";
      quote.output_amount_raw = "1454297535508463832644";
    }
  });
  const tokens = [
    { chainId: 1, address: CRV, symbol: sellSymbol, name: "Curve", decimals: 18 },
    { chainId: 1, address: CRVUSD, symbol: buySymbol, name: "Curve USD", decimals: 18 },
  ];
  await page.route("**/api/tokenlist", async (route) => {
    await metadata.promise;
    await route.fulfill({ json: { tokens, tokenlists: [{ name: "Default", tokens }] } });
  });
  await page.route("**/api/token-metadata?**", async (route) => {
    await metadata.promise;
    const address = new URL(route.request().url()).searchParams.get("address");
    await route.fulfill({
      json: tokens.find((token) => token.address.toLowerCase() === address?.toLowerCase()),
    });
  });
  await page.route("**/api/quote?**", async (route) => {
    await quote.promise;
    await route.fallback();
  });
  await page.goto(`/?chainId=1&from=${CRV}&to=${CRVUSD}&amount=${amount}&slippageBps=3`);
  const sell = page.locator("#sell-amount");
  const receive = page.locator(".venue-card .amounts > strong");
  const copySell = page.getByRole("button", { name: "Copy sell amount" });
  const copyBuy = page.getByRole("button", { name: "Copy buy amount" });
  await expect(sell).toHaveValue(amount);
  await expect(copySell).toBeEnabled();
  await expect(copyBuy).toHaveCount(0);
  const positions = () =>
    page
      .locator(
        ".amount-fields, .trade-options button, .amount-group, .swap-tokens, .swap-actions button, .amount-group .amount-copy"
      )
      .evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return [rect.left, rect.top + window.scrollY, rect.width, rect.height];
        })
      );
  const before = await positions();
  await expect(receive).toHaveCount(0);
  metadata.resolve(true);
  await expect(page.getByRole("status", { name: "Quote loading status" })).toContainText("Loading");
  await expect(receive).toHaveCount(0);
  await expect(copyBuy).toHaveCount(0);
  await expect(sell).toHaveValue(amount);
  expect(await positions()).toEqual(before);
  quote.resolve(true);
  await expect(receive).toHaveText(`${output} ${buySymbol}`);
  expect(await positions()).toEqual(before);
  const sellPanel = page.locator(".amount-group").nth(0);
  const buyPanel = page.locator(".amount-group").nth(1);
  const swap = page.getByRole("button", { name: "Swap tokens" });
  const sellBox = await sellPanel.boundingBox();
  const buyBox = await buyPanel.boundingBox();
  const swapBox = await swap.boundingBox();
  if (!sellBox || !buyBox || !swapBox) throw new Error("Missing swap panel");
  expect(sellBox.x).toBe(buyBox.x);
  expect(sellBox.width).toBe(buyBox.width);
  const seam = (sellBox.y + sellBox.height + buyBox.y) / 2;
  expect(buyBox.y - sellBox.y - sellBox.height).toBeCloseTo(8, 0);
  expect(swapBox.y + swapBox.height / 2).toBeCloseTo(seam, 0);
  expect(swapBox.x + swapBox.width / 2).toBeCloseTo(sellBox.x + sellBox.width / 2, 0);
  expect(swapBox.width).toBeGreaterThanOrEqual(44);
  expect(swapBox.height).toBeGreaterThanOrEqual(44);
  const arrows = swap.locator("span");
  await expect(arrows).toHaveCSS("border-style", "solid");
  await expect(arrows).toHaveCSS("border-width", "1px");
  const icon = await arrows.boundingBox();
  if (!icon) throw new Error("Missing switch icon");
  const symbolTop = await buyPanel.locator(".selected-symbol").evaluate((symbol) => {
    const text = document.createRange();
    text.selectNodeContents(symbol);
    return text.getBoundingClientRect().top;
  });
  expect(symbolTop).toBeGreaterThanOrEqual(icon.y + icon.height);
  const sellInput = await sell.boundingBox();
  const buyPicker = await buyPanel.getByRole("combobox", { name: "To token" }).boundingBox();
  if (!sellInput || !buyPicker) throw new Error("Missing controls beside the switch");
  expect(sellInput.y + sellInput.height).toBeCloseTo(sellBox.y + sellBox.height - 9, 0);
  expect(buyPicker.y).toBeCloseTo(buyBox.y + 9, 0);
  const routeInfo = page.getByRole("button", { name: "About DEX prices" });
  await expect(routeInfo).toBeVisible();
  const rightEdge = sellBox.x + sellBox.width;
  await expectRightAlignedIcons(page, rightEdge);
  for (const [panel, side, symbol] of [
    [sellPanel, "From", sellSymbol],
    [buyPanel, "To", buySymbol],
  ] as const) {
    const token = await panel.getByRole("combobox", { name: `${side} token` }).boundingBox();
    if (!token) throw new Error("Missing token picker");
    if (side === "From") {
      const value = await panel.getByRole("spinbutton").boundingBox();
      if (!value) throw new Error("Missing amount");
      expect(value.y).toBeGreaterThanOrEqual(token.y + token.height);
      expect(value.width).toBeGreaterThan(token.width);
      const textStart = await panel
        .getByRole("spinbutton")
        .evaluate(
          (input) =>
            input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft)
        );
      const labelBounds = await panel.locator(".amount-label").boundingBox();
      if (!labelBounds) throw new Error("Missing amount label");
      expect(textStart).toBeCloseTo(labelBounds.x, 0);
      expect(value.height).toBeGreaterThanOrEqual(44);
    } else {
      await expect(panel.getByRole("spinbutton")).toHaveCount(0);
    }
    expect(token.height).toBeGreaterThanOrEqual(44);
    const info = await panel
      .getByRole("button", { name: `${side === "From" ? "Sell" : "Buy"} token details` })
      .boundingBox();
    const copy = await (side === "From" ? copySell : copyBuy).boundingBox();
    const chevron = await panel.locator(".disclosure-chevron").boundingBox();
    if (!info || !copy || !chevron) throw new Error("Missing token icons");
    expect(rightEdge - info.x - info.width).toBeCloseTo(1, 0);
    if (side === "From") expect(copy.x).toBeCloseTo(info.x, 0);
    expect(chevron.y + chevron.height / 2).toBeCloseTo(info.y + info.height / 2, 0);
    const infoIcon = await panel.locator(".info-trigger span").boundingBox();
    const copyIcon = await (side === "From" ? copySell : copyBuy).locator("svg").boundingBox();
    if (!infoIcon || !copyIcon) throw new Error("Missing token icons");
    if (side === "From")
      expect(copyIcon.x + copyIcon.width / 2).toBeCloseTo(infoIcon.x + infoIcon.width / 2, 0);
    expect(chevron.x + chevron.width / 2).toBeCloseTo(infoIcon.x + infoIcon.width / 2 - 48, 0);
    const label = panel.locator(".selected-symbol");
    await expect(label).toHaveText(symbol);
    expect(
      await label.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return element.scrollWidth <= element.clientWidth && text.getClientRects().length <= 2;
      })
    ).toBe(true);
  }
  const connect = page.getByRole("button", { name: "Connect wallet", exact: true });
  await expect(connect).toBeInViewport({ ratio: 1 });
  expect(await connect.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true
  );
  const chainText = page.locator(".chain-button-text");
  expect(await chainText.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true
  );
  for (const [button, value] of [
    [copySell, amount],
    [copyBuy, output],
  ] as const) {
    const bounds = await button.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    if (browserName === "chromium") await button.press("Enter");
    else await button.click();
    await expect(button).toHaveAttribute("title", "Copied");
    const clipboard = await page.evaluate(
      (native) =>
        native ? navigator.clipboard.readText() : sessionStorage.getItem("copied-amount"),
      browserName === "chromium"
    );
    expect(clipboard).toBe(value);
  }
  await expect(page.getByRole("button", { name: "Exact Input", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(page.getByRole("group", { name: "Exchange rate", exact: true })).toHaveCount(0);
  expect(await positions()).toEqual(before);
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  const slippage = page.getByRole("button", { name: "Edit slippage" });
  await expect(slippage).toHaveText("0.03%");
  await expect(slippage).toHaveAccessibleName("Edit slippage, 0.03%");
  const settings = page.locator(".slippage-presets");
  await expect(settings.locator("> span:first-child")).toHaveText("Max slippage");
  await expect(dex.getByRole("button", { name: "Edit slippage" })).toHaveCount(0);
  const row = await settings.boundingBox();
  const button = await slippage.boundingBox();
  const actions = await page.locator(".swap-actions").boundingBox();
  if (!row || !button || !actions) throw new Error("Missing slippage or swap actions");
  expect(row.height).toBe(52);
  expect(button.height).toBe(44);
  expect(button.width).toBeGreaterThanOrEqual(44);
  expect(button.width).toBeLessThan(row.width / 2);
  expect(button.y - row.y).toBeCloseTo(4, 0);
  expect(row.y + row.height - button.y - button.height).toBeCloseTo(4, 0);
  expect(row.x + row.width - button.x - button.width).toBeCloseTo(4, 0);
  expect(row.x).toBeCloseTo(actions.x, 0);
  expect(row.width).toBeCloseTo(actions.width, 0);
  await expect(slippage).toHaveCSS("font-size", "13px");
  expect(actions.y - row.y - row.height).toBeCloseTo(8, 0);
  if (hasTouch) {
    await slippage.tap();
    await expect(slippage).toHaveAttribute("aria-expanded", "true");
    await slippage.tap();
    await expect(slippage).toHaveAttribute("aria-expanded", "false");
  }
  await slippage.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("spinbutton", { name: "Custom slippage in basis points" })
  ).toBeVisible();
  expect(await positions()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(slippage).toBeFocused();
  await expect(
    page.getByRole("spinbutton", { name: "Custom slippage in basis points" })
  ).toBeHidden();
  const total = dex.locator(".amounts > strong");
  await expect(total.locator("span").first()).toHaveText(output);
  await expect(total).toHaveText(`${output} ${buySymbol}`);
  await expect(dex).not.toContainText(amount);
  expect(await total.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const rates = dex.getByRole("group", { name: "DEX average trade price" });
  await expect(rates).toContainText(`1 ${sellSymbol} = 0.349453 ${buySymbol}`);
  await expect(rates).toContainText(`1 ${buySymbol} = 2.86161 ${sellSymbol}`);
  const route = dex.getByRole("region", { name: "Selected DEX route" });
  await expect(route).toBeVisible();
  await expect(route.getByRole("heading", { name: "Selected DEX route" })).toHaveCount(0);
  await expect(route.getByText(output, { exact: true })).toHaveCount(0);
  await expect(route.getByRole("group", { name: /trade price/ })).toHaveCount(0);
  const totalsBox = await dex.locator(".amounts").boundingBox();
  if (!totalsBox) throw new Error("Missing DEX summary");
  const cardBox = await dex.boundingBox();
  if (!cardBox) throw new Error("Missing DEX card");
  expect(totalsBox.x + totalsBox.width / 2).toBeCloseTo(cardBox.x + cardBox.width / 2, 0);
  const copyIcon = await copyBuy.locator("svg").boundingBox();
  if (!copyIcon) throw new Error("Missing quote copy icon");
  expect(totalsBox.x + totalsBox.width - copyIcon.x - copyIcon.width / 2).toBeCloseTo(22, 0);
  const ratesBox = await rates.boundingBox();
  if (!ratesBox) throw new Error("Quote totals and rates must be visible");
  expect(ratesBox.y).toBeGreaterThanOrEqual(totalsBox.y + totalsBox.height);
  const next = deferred<boolean>();
  await page.route("**/api/quote?**", async (route) => {
    await next.promise;
    await route.fallback();
  });
  const dexControls = () =>
    dex
      .getByRole("button", { name: "About DEX prices" })
      .or(dex.getByRole("button", { name: "Refresh DEX quotes" }))
      .or(slippage)
      .or(dex.getByRole("button", { name: "Review DEX route" }))
      .evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return [rect.left, rect.top + window.scrollY, rect.width, rect.height];
        })
      );
  const controlsBeforeRefresh = await dexControls();
  expect(controlsBeforeRefresh).toHaveLength(4);
  const refresh = dex.getByRole("button", { name: "Refresh DEX quotes" });
  const status = dex.getByRole("status", { name: "Quote loading status" });
  const timer = dex.getByRole("timer", { name: "DEX quote age" });
  await refresh.click();
  await expect(status).toHaveText("Refreshing…");
  await expect(refresh).toBeDisabled();
  await expect(timer).toHaveText(/^\d+s ago$/);
  await expect(receive).toHaveText(`${output} ${buySymbol}`);
  await expect(rates).toContainText(`1 ${sellSymbol} = 0.349453 ${buySymbol}`);
  await expect(rates).toContainText(`1 ${buySymbol} = 2.86161 ${sellSymbol}`);
  expect(await positions()).toEqual(before);
  expect(await dexControls()).toEqual(controlsBeforeRefresh);
  next.resolve(true);
  await expect(timer).toHaveText(/^\d+s ago$/);
  await expect(refresh).toBeEnabled();
  expect(await dexControls()).toEqual(controlsBeforeRefresh);
  await expect(page.getByRole("button", { name: "Compare Quotes", exact: true })).toBeEnabled();
  await page.locator("details.provider-list summary").click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
  await page.screenshot({ path: info.outputPath("compact-trade.png"), fullPage: true });
});
