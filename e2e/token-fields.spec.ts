import { test, expect, type Locator } from "@playwright/test";
import { parseUnits } from "viem";
import { fixture } from "./fixtures.js";
import { deferred, FROM, TO } from "../packages/frontend/src/__tests__/quote-fixture.js";

const YFI = "0x0bc529c00C6401aEF6D220BE8C6Ea1667F6Ad93e";

test("keeps token fields compact with one full address and a working copy button", async ({
  page,
  context,
  browserName,
  isMobile,
}, info) => {
  const tokens = [
    { chainId: 1, address: FROM, name: "USD Coin", symbol: "USDC", decimals: 6 },
    { chainId: 1, address: YFI, name: "yearn.finance", symbol: "YFI", decimals: 18 },
  ];
  await fixture(page, (comparison) => {
    for (const quote of comparison.quotes) {
      quote.to_symbol = "YFI";
      quote.output_amount = "0.75";
      quote.output_amount_raw = "750000000000000000";
    }
  });
  await page.route("**/api/tokenlist", (route) =>
    route.fulfill({ json: { tokens, tokenlists: [{ name: "Default", tokens }] } })
  );
  await page.route("**/api/token-metadata?**", (route) =>
    route.fulfill({
      json: tokens.find(
        (token) =>
          token.address.toLowerCase() ===
          new URL(route.request().url()).searchParams.get("address")?.toLowerCase()
      ),
    })
  );
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  } else {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            sessionStorage.setItem("copied-token-address", text);
          },
        },
      });
    });
  }
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto(`/?chainId=1&from=${FROM}&to=${YFI}&amount=1500&slippageBps=50`);
  await expect(page.locator(".venue-card .amounts > strong")).toContainText("0.75");
  await page.screenshot({ path: info.outputPath("token-fields.png"), fullPage: true });
  await expect(page.getByRole("combobox", { name: "From token", exact: true })).toHaveValue("USDC");
  await expect(page.getByRole("combobox", { name: "To token", exact: true })).toHaveValue("YFI");
  for (const [side, address] of [
    ["from", FROM],
    ["to", YFI],
  ] as const) {
    if (browserName === "chromium") await page.mouse.move(0, 0);
    await expect(page.locator(".token-pair").getByText(address, { exact: true })).toBeHidden();
    const trigger = page.getByRole("button", {
      name: side === "from" ? "Sell token details" : "Buy token details",
    });
    const addressText = page.locator(".selected-token-address").filter({ hasText: address });
    if (browserName === "chromium") {
      await trigger.hover();
      await expect(addressText).toBeVisible();
      expect(
        await addressText.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length;
        })
      ).toBe(1);
    }
    if (isMobile) await trigger.tap();
    else await trigger.click();
    const button = page.getByRole("button", { name: `Copy ${side} token address`, exact: true });
    const row = button.locator("..");
    await expect(row.locator(".selected-token-address")).toHaveText(address);
    await expect(row.locator("..").getByText("Change token", { exact: true })).toHaveCount(0);
    await expect(page.locator(".token-pair").getByText(address, { exact: true })).toHaveCount(1);
    const size = await button.boundingBox();
    if (!size) throw new Error("Missing copy button");
    expect(size.width).toBeGreaterThanOrEqual(44);
    expect(size.height).toBeGreaterThanOrEqual(44);
    if (isMobile) await button.tap();
    else await button.click();
    await expect(button).toHaveText("Copied");
    const clipboard = await page.evaluate(
      async (native) =>
        native ? navigator.clipboard.readText() : sessionStorage.getItem("copied-token-address"),
      browserName === "chromium"
    );
    expect(clipboard).toBe(address);
    if (isMobile) await trigger.tap();
    else await page.keyboard.press("Escape");
    await expect(addressText).toBeHidden();
  }
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 844 });
    for (const [side, address] of [
      ["Sell", FROM],
      ["Buy", YFI],
    ] as const) {
      const trigger = page.getByRole("button", { name: `${side} token details` });
      await trigger.tap();
      const text = page.locator(".token-pair").getByText(address, { exact: true });
      await expect(text).toBeVisible();
      const bounds = await text.locator("../..").boundingBox();
      if (!bounds) throw new Error("Missing token details popover");
      expect(bounds.width).toBeCloseTo(304, 0);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
      expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true
      );
      await trigger.tap();
      await expect(text).toBeHidden();
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("shows the symbol and full address above the wrapping name in both token dropdowns", async ({
  page,
  isMobile,
}) => {
  const token = {
    chainId: 1,
    address: YFI,
    name: "A Long Token Name for Wrapped Assets With Several Words That Should All Stay Visible in the Dropdown Even When the Browser Uses a Narrower System Font on a Wide Desktop Screen",
    symbol: "YFI",
    decimals: 18,
  };
  await fixture(page);
  await page.route("**/api/tokenlist", (route) =>
    route.fulfill({ json: { tokens: [token], tokenlists: [{ name: "Default", tokens: [token] }] } })
  );
  if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}`);

  for (const side of ["From", "To"]) {
    const field = page.getByRole("combobox", { name: side + " token", exact: true });
    await field.fill(token.symbol);
    const option = page.getByRole("option", { name: /YFI/ });
    const title = option.locator(".autocomplete-title");
    const name = option.getByText(token.name, { exact: true });
    const separator = option.getByText("-", { exact: true });
    await expect(title).toHaveText(`${token.symbol} - ${token.address}`);
    if (isMobile) await expect(separator).toBeHidden();
    else await expect(separator).toBeVisible();
    const symbolBounds = await option.getByText(token.symbol, { exact: true }).boundingBox();
    const addressBounds = await option.getByText(token.address, { exact: true }).boundingBox();
    if (!symbolBounds || !addressBounds) throw new Error("Missing token title text");
    if (isMobile) {
      expect(addressBounds.y).toBeGreaterThanOrEqual(symbolBounds.y + symbolBounds.height);
    } else {
      expect(addressBounds.y).toBeLessThan(symbolBounds.y + symbolBounds.height);
      expect(addressBounds.x).toBeGreaterThan(symbolBounds.x + symbolBounds.width);
    }
    await expect(name).toBeVisible();
    const titleBounds = await title.boundingBox();
    const panelBounds = await option.locator("../..").boundingBox();
    const inputBounds = await field
      .locator("xpath=ancestor::div[contains(@class, 'amount-group')]")
      .boundingBox();
    if (!titleBounds || !panelBounds || !inputBounds)
      throw new Error("Missing token dropdown geometry");
    expect(panelBounds.x).toBeCloseTo(inputBounds.x, 0);
    expect(panelBounds.width).toBeCloseTo(inputBounds.width, 0);
    await expectAddressOnOneLine(option.getByText(token.address, { exact: true }));
    const lines = await name.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const row = element.closest('[role="option"]')?.getBoundingClientRect();
      if (!row) throw new Error("Missing token option");
      return Array.from(range.getClientRects(), ({ top, right, bottom }) => ({
        top,
        fits: right <= row.right && bottom <= row.bottom,
      }));
    });
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]?.top).toBeGreaterThanOrEqual(titleBounds.y + titleBounds.height);
    expect(lines.every(({ fits }) => fits)).toBe(true);
    if (isMobile) {
      await page.setViewportSize({ width: 600, height: 540 });
      await expect(separator).toBeVisible();
      await page.setViewportSize({ width: 320, height: 844 });
      await expect(separator).toBeHidden();
    }
    await field.press("Escape");
  }
});

async function expectAddressOnOneLine(address: Locator) {
  await expect(address).toBeVisible();
  expect(
    await address.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = Array.from(range.getClientRects());
      const row = element.closest('[role="option"]')?.getBoundingClientRect();
      return (
        lines.length === 1 &&
        row !== undefined &&
        lines.every(({ left, right }) => left >= row.left && right <= row.right)
      );
    })
  ).toBe(true);
}

test("omits the separator when a token has no distinct name", async ({ page, isMobile }) => {
  const tokens = [
    { chainId: 1, address: YFI, symbol: "NONAME", decimals: 18 },
    {
      chainId: 1,
      address: "0x1111111111111111111111111111111111111111",
      symbol: "NONAME",
      name: "NONAME",
      decimals: 18,
    },
  ];
  await fixture(page);
  await page.route("**/api/tokenlist", (route) =>
    route.fulfill({ json: { tokens, tokenlists: [{ name: "Default", tokens }] } })
  );
  if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}`);
  await page.getByRole("combobox", { name: "From token", exact: true }).fill("NONAME");

  for (const token of tokens) {
    const option = page.getByRole("option").filter({ hasText: token.address });
    await expect(option.locator(".autocomplete-title")).toHaveText(`NONAME ${token.address}`);
    await expect(option.locator(".autocomplete-name")).toHaveCount(0);
    await expectAddressOnOneLine(option.getByText(token.address, { exact: true }));
  }
});

test("toggles the allowed token list on both selectors and saves the choice", async ({ page }) => {
  const tokens = [{ chainId: 1, address: YFI, name: "YFI", symbol: "YFI", decimals: 18 }];
  const releaseList = deferred<undefined>();
  await fixture(page);
  await page.route("**/api/allowed-tokenlist.json", async (route) => {
    await releaseList.promise;
    await route.fulfill({ json: { name: "Flashprofits allowed token list", tokens } });
  });
  await page.goto("/?chainId=1&from=" + FROM + "&to=" + TO);
  const openSettings = page.getByRole("button", { name: "Open settings" });
  const closeSettings = page.getByRole("button", { name: "Close settings" });
  const allowed = page.getByRole("checkbox", { name: "Flashprofits allowed token list" });
  const denied = page.getByRole("checkbox", { name: "Filter blocked tokens and routes" });
  await openSettings.click();
  await expect(
    page.getByRole("heading", { name: "Allowed token lists", exact: true })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Flashprofits denied token list" })).toBeVisible();
  await expect(allowed).toBeChecked();
  await expect(denied).toBeChecked();
  await allowed.scrollIntoViewIfNeeded();
  const loadingPosition = await allowed.boundingBox();
  releaseList.resolve(undefined);
  await expect(allowed.locator("../..").getByText("1 token", { exact: true })).toBeVisible();
  expect(await allowed.boundingBox()).toEqual(loadingPosition);
  await closeSettings.click();

  async function expectInBothSelectors(visible: boolean) {
    for (const side of ["From", "To"]) {
      const field = page.getByRole("combobox", { name: side + " token", exact: true });
      await field.fill("YFI");
      const option = page.getByRole("option", { name: /YFI/ });
      if (visible) await expect(option).toBeVisible();
      else await expect(option).toHaveCount(0);
      await field.press("Escape");
    }
  }

  await expectInBothSelectors(true);
  await openSettings.click();
  await allowed.uncheck();
  await expect(denied).toBeChecked();
  await closeSettings.click();
  await expectInBothSelectors(false);
  await page.reload();
  await openSettings.click();
  await expect(allowed).not.toBeChecked();
  await allowed.check();
  await closeSettings.click();
  await expectInBothSelectors(true);
});

test("adds a hosted token list and imports a JSON list alongside Flashprofits", async ({
  page,
}) => {
  const hosted = {
    chainId: 1,
    address: "0x1111111111111111111111111111111111111111",
    name: "Hosted Token",
    symbol: "HOSTED",
    decimals: 18,
  };
  const imported = {
    ...hosted,
    address: "0x2222222222222222222222222222222222222222",
    name: "Imported Token",
    symbol: "IMPORTED",
  };
  const customUrl = "https://custom.example/tokens.json";
  await fixture(page);
  await page.route(customUrl, (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { name: "My hosted list", tokens: [hosted] },
    })
  );
  await page.route("**/api/allowed-tokenlist.json", (route) =>
    route.fulfill({
      json: {
        name: "Flashprofits allowed token list",
        tokens: [{ ...hosted, address: YFI, name: "YFI", symbol: "YFI" }],
      },
    })
  );
  await page.goto("/?chainId=1&from=" + FROM + "&to=" + TO);
  const openSettings = page.getByRole("button", { name: "Open settings" });
  const closeSettings = page.getByRole("button", { name: "Close settings" });
  const flashprofits = page.getByRole("checkbox", { name: "Flashprofits allowed token list" });
  const hostedToggle = page.getByRole("checkbox", { name: "My hosted list" });
  await openSettings.click();
  await expect(flashprofits).toBeChecked();
  await page.getByRole("textbox", { name: "Token list URL" }).fill(customUrl);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(hostedToggle).toBeChecked();

  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Import My Tokens" }).click(),
  ]);
  await chooser.setFiles({
    name: "my-tokens.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ name: "My file list", tokens: [imported] })),
  });
  await expect(page.getByText("Imported 1 token", { exact: true })).toBeVisible();
  await expect(page.getByText(imported.address, { exact: true })).toBeVisible();
  await flashprofits.uncheck();
  await closeSettings.click();
  await page.reload();

  await openSettings.click();
  await expect(flashprofits).not.toBeChecked();
  await expect(hostedToggle).toBeChecked();
  await expect(page.getByText(imported.address, { exact: true })).toBeVisible();
  await closeSettings.click();
  for (const side of ["From", "To"]) {
    const field = page.getByRole("combobox", { name: side + " token", exact: true });
    for (const symbol of [hosted.symbol, imported.symbol]) {
      await field.fill(symbol);
      await expect(page.getByRole("option", { name: new RegExp(symbol) })).toBeVisible();
      await field.press("Escape");
    }
  }
});

test("adds, restores, toggles, and removes a personal ignore list", async ({ page }) => {
  const address = "0x1111111111111111111111111111111111111111";
  const token = { chainId: 1, address, name: "Hidden Token", symbol: "HIDDEN", decimals: 18 };
  const ignoreUrl = "https://custom.example/ignore.json";
  await fixture(page);
  await page.route("**/api/allowed-tokenlist.json", (route) =>
    route.fulfill({ json: { name: "Flashprofits allowed token list", tokens: [token] } })
  );
  await page.route(ignoreUrl, (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { name: "My ignore list", tokens: [token] },
    })
  );
  await page.goto("/?chainId=1&from=" + FROM + "&to=" + TO);

  const openSettings = page.getByRole("button", { name: "Open settings" });
  const closeSettings = page.getByRole("button", { name: "Close settings" });
  const ignore = page.getByRole("checkbox", { name: "My ignore list" });
  const remove = page.getByRole("button", { name: "Remove My ignore list" });
  const from = page.getByRole("combobox", { name: "From token", exact: true });
  const option = page.getByRole("option", { name: /HIDDEN/ });
  await from.fill("HIDDEN");
  await expect(option).toBeVisible();
  await from.press("Escape");

  await openSettings.click();
  await page.getByRole("textbox", { name: "Ignore list URL" }).fill(ignoreUrl);
  await page.getByRole("button", { name: "Add ignore list" }).click();
  await expect(ignore).toBeChecked();
  await closeSettings.click();

  for (const side of ["From", "To"]) {
    const field = page.getByRole("combobox", { name: side + " token", exact: true });
    await field.fill("HIDDEN");
    await expect(page.getByText("No tokens match", { exact: true })).toBeVisible();
    await expect(option).toHaveCount(0);
    await field.fill(address);
    const warning = page.getByRole("alert").filter({ hasText: "My ignore list" });
    await expect(warning).toContainText("This token is on one of your ignore lists.");
    await expect(warning.getByRole("link", { name: "Source" })).toHaveAttribute("href", ignoreUrl);
    await field.fill("");
  }

  await page.reload();
  await openSettings.click();
  const ignoredRow = page.locator(".tokenlist-entry").filter({ has: ignore });
  await expect(ignoredRow.getByText("1 token", { exact: true })).toBeVisible();
  await ignore.uncheck();
  await expect(ignore).not.toBeChecked();
  await closeSettings.click();
  await from.fill("HIDDEN");
  await expect(option).toBeVisible();
  await from.press("Escape");

  await openSettings.click();
  await ignore.check();
  await expect(ignore).toBeChecked();
  await remove.click();
  await expect(remove).toHaveCount(0);
  await closeSettings.click();
  await from.fill("HIDDEN");
  await expect(option).toBeVisible();
});

test("filters blocked tokens from both selectors and explains a pasted address", async ({
  page,
}) => {
  const address = "0xce3f08e664693ca792cace4af1364d5e220827b2";
  const token = { chainId: 1, address, name: "Old Saitama", symbol: "SAITAMA", decimals: 9 };
  const blockSourceUrl = "https://example.org/official/long-saitama-migration-notice";
  await fixture(page);
  await page.route("https://tokens.uniswap.org/**", (route) =>
    route.fulfill({ json: { name: "External list", tokens: [token] } })
  );
  await page.route("**/api/allowed-tokenlist.json", (route) =>
    route.fulfill({ json: { name: "Flashprofits allowed token list", tokens: [token] } })
  );
  await page.addInitScript((saved) => {
    localStorage.setItem("localTokenList", JSON.stringify({ tokens: [saved] }));
  }, token);
  await page.route("**/api/blocked-tokenlist.json", (route) =>
    route.fulfill({
      json: {
        name: "Flashprofits Blocked",
        timestamp: "2026-11-16T07:30:00Z",
        version: { major: 1, minor: 0, patch: 0 },
        tokens: [
          {
            ...token,
            extensions: {
              blockSource: "Flashprofits",
              blockReason: "This SAITAMA contract migrated.",
              blockSourceUrl: { "0": blockSourceUrl.slice(0, 42), "1": blockSourceUrl.slice(42) },
            },
          },
        ],
      },
    })
  );
  let blockedMetadataRequests = 0;
  await page.route("**/api/token-metadata?**", (route) => {
    if (new URL(route.request().url()).searchParams.get("address")?.toLowerCase() === address)
      blockedMetadataRequests++;
    return route.fallback();
  });
  await page.goto("/?chainId=1&from=" + FROM + "&to=" + TO);
  for (const side of ["From", "To"]) {
    const field = page.getByRole("combobox", { name: side + " token", exact: true });
    await field.fill("SAITAMA");
    await expect(page.getByText("No tokens match", { exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: /SAITAMA/ })).toHaveCount(0);
    const pasted = "0x" + address.slice(2).toUpperCase();
    await field.fill(pasted);
    const warning = page.getByRole("alert").filter({ hasText: "Token blocked by Flashprofits." });
    await expect(warning).toContainText("This SAITAMA contract migrated.");
    await expect(warning.getByRole("link", { name: "Source" })).toHaveAttribute(
      "href",
      blockSourceUrl
    );
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await field.press("Tab");
    await expect(field).toHaveValue(pasted);
    await expect(page.getByRole("dialog", { name: "Unrecognized Token" })).toHaveCount(0);
    await expect(page.locator(".submit-btn")).toBeDisabled();
    await field.fill("");
  }
  expect(blockedMetadataRequests).toBe(0);
  await page.getByRole("button", { name: "Open settings" }).click();
  const filter = page.getByRole("checkbox", { name: "Filter blocked tokens and routes" });
  await expect(filter).toBeChecked();
  await filter.uncheck();
  await page.getByRole("button", { name: "Close settings" }).click();
  const from = page.getByRole("combobox", { name: "From token", exact: true });
  await from.fill("SAITAMA");
  await page.getByRole("option", { name: /SAITAMA/ }).click();
  await expect(from).toHaveValue("SAITAMA");
  await expect(
    page.getByRole("alert").filter({ hasText: "Token blocked by Flashprofits." })
  ).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(filter).not.toBeChecked();
  await filter.check();
  await page.getByRole("button", { name: "Close settings" }).click();
  await from.fill(address);
  await expect(
    page.getByRole("alert").filter({ hasText: "Token blocked by Flashprofits." })
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const mode of ["exactIn", "exactOut"] as const) {
  test(`swaps tokens and amounts while keeping ${mode}`, async ({ page }) => {
    const sellAmount = mode === "exactIn" ? "150" : "150.25";
    const buyAmount = mode === "exactIn" ? "149.75" : "150";
    const reverseSell = mode === "exactIn" ? buyAmount : "150.5";
    const reverseBuy = mode === "exactOut" ? sellAmount : "150.75";
    const reverseQuote = deferred<undefined>();
    await fixture(page, (comparison) => {
      for (const quote of comparison.quotes) {
        if (quote.from === FROM) {
          quote.input_amount = sellAmount;
          quote.output_amount = buyAmount;
        } else {
          quote.input_amount = reverseSell;
          quote.output_amount = reverseBuy;
        }
        quote.input_amount_raw = parseUnits(quote.input_amount, 6).toString();
        quote.output_amount_raw = parseUnits(quote.output_amount, 6).toString();
      }
    });
    await page.route("**/api/quote?**", async (route) => {
      if (new URL(route.request().url()).searchParams.get("from") === TO)
        await reverseQuote.promise;
      await route.fallback();
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=150&mode=${mode}`);
    const from = page.getByRole("combobox", { name: "From token", exact: true });
    const to = page.getByRole("combobox", { name: "To token", exact: true });
    const swap = page.getByRole("button", { name: "Swap tokens", exact: true });
    await expect(from).toHaveValue("USDC");
    await expect(to).toHaveValue("USDT");
    const exact = page.locator(mode === "exactIn" ? "#sell-amount" : "#receive-amount");
    const quoted = page.locator(".venue-card .amounts > strong");
    const selectedMode = page.getByRole("button", {
      name: mode === "exactIn" ? "Exact Input" : "Exact Output",
      exact: true,
    });
    const exactInput = page.getByRole("button", { name: "Exact Input", exact: true });
    await expect(exactInput).toHaveAccessibleDescription("Recommended");
    await expect(exactInput.getByText("⭐")).toBeVisible();
    await expect(exact).toHaveValue(mode === "exactIn" ? sellAmount : buyAmount);
    await expect(quoted).toContainText(mode === "exactIn" ? buyAmount : sellAmount);
    const compare = page.getByRole("button", { name: "Compare Quotes", exact: true });
    const position = () =>
      Promise.all([swap.boundingBox(), page.locator(".submit-btn").boundingBox()]);
    const before = await position();

    const reversedQuote = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/quote" &&
        url.searchParams.get("from") === TO &&
        url.searchParams.get("to") === FROM
      );
    });
    try {
      await swap.click();
      await expect(from).toHaveValue("USDT");
      await expect(to).toHaveValue("USDC");
      await expect(exact).toHaveValue(mode === "exactIn" ? buyAmount : sellAmount);
      await expect(quoted).toHaveCount(0);
      await expect(selectedMode).toHaveAttribute("aria-pressed", "true");

      expect(await position()).toEqual(before);
      const params = new URL((await reversedQuote).url()).searchParams;
      expect(params.get("amount")).toBe(mode === "exactIn" ? buyAmount : sellAmount);
      expect(params.get("mode")).toBe(mode);
    } finally {
      reverseQuote.resolve(undefined);
    }
    await expect(exact).toHaveValue(mode === "exactIn" ? reverseSell : reverseBuy);
    await expect(quoted).toContainText(mode === "exactIn" ? reverseBuy : reverseSell);
    await expect(selectedMode).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Previous amount", { exact: true })).toHaveCount(0);
    await expect(compare).toBeEnabled();
    expect(await position()).toEqual(before);

    await to.click();
    await to.press("Backspace");
    await expect(swap).toBeDisabled();
  });
}

for (const narrow of [false, true]) {
  test(`keeps fields and amounts fixed when addresses appear and clear at ${narrow ? "320px" : "the default viewport"}`, async ({
    page,
    isMobile,
  }, info) => {
    test.skip(narrow && !isMobile, "The narrow viewport covers mobile WebKit");
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("The address layout check requires a viewport");
    const width = narrow ? 320 : viewport.width;
    await page.setViewportSize({ width, height: viewport.height });
    await fixture(page);
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}`);
    const from = page.getByRole("combobox", { name: "From token", exact: true });
    const to = page.getByRole("combobox", { name: "To token", exact: true });
    await expect(from).toHaveValue("USDC");
    await expect(to).toHaveValue("USDT");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const positions = () =>
      page.locator(".compare-form").evaluate((form) =>
        [
          ...form.querySelectorAll(
            ".amount-fields, .mode-toggle-row, .amount-group, .swap-seam > button"
          ),
        ].map((element) => {
          const rect = element.getBoundingClientRect();
          return { top: rect.top + window.scrollY, height: rect.height };
        })
      );
    await from.press("Backspace");
    await to.press("Backspace");
    await expect(from).toHaveValue("");
    await expect(to).toHaveValue("");
    const empty = await positions();
    expect(empty).toHaveLength(5);
    await page.screenshot({ path: info.outputPath(`empty-addresses-${width}.png`) });

    for (const [input, symbol, address] of [
      [from, "USDC", FROM],
      [to, "USDT", TO],
    ] as const) {
      await input.fill(symbol);
      await page.getByRole("option").filter({ hasText: address }).click();
      await expect(input).toHaveValue(symbol);
      expect(await positions()).toEqual(empty);
    }
    await page.screenshot({ path: info.outputPath(`selected-addresses-${width}.png`) });
    await from.press("Backspace");
    await expect(from).toHaveValue("");
    expect(await positions()).toEqual(empty);
    await to.press("Backspace");
    await expect(to).toHaveValue("");
    expect(await positions()).toEqual(empty);
  });
}
