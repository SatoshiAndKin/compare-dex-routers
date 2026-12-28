import { test, expect, type Page } from "@playwright/test";
import { encodeFunctionResult, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import { FROM, TO, SENDER, deferred } from "../packages/frontend/src/__tests__/quote-fixture.js";

import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";

async function expectVisibleControls(page: Page) {
  const controls = page.locator(
    'button:visible, a[href]:visible, summary:visible, [role="option"]:visible, .token-input-field:visible, .amount-input:visible'
  );
  const unmarked = await controls.evaluateAll((elements) =>
    elements.flatMap((element) => {
      if (element.matches(".icon-button")) {
        return getComputedStyle(element).borderWidth === "0px"
          ? []
          : [element.getAttribute("aria-label")];
      }
      const box = element.matches(".disclosure-summary") ? element.parentElement : element;
      if (!box) throw new Error("Missing control box");
      const style = getComputedStyle(box);
      const bordered = ["top", "right", "bottom", "left"].every(
        (side) => parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0
      );
      const outlined = parseFloat(style.outlineWidth) > 0 && style.outlineOffset.startsWith("-");
      if (bordered || outlined || style.textDecorationLine.includes("underline")) return [];
      return [element.getAttribute("aria-label") ?? element.textContent?.trim()];
    })
  );
  expect(unmarked).toEqual([]);
}

test("uses one trailing chevron for pickers and disclosures", async ({ page }) => {
  await fixture(page, (comparison) => {
    comparison.failures.push({
      provider: "velora",
      stage: "quote",
      error: { name: "Error", message: "Test quote unavailable", code: "UNAVAILABLE" },
    });
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const assertChevron = async (trigger: ReturnType<typeof page.locator>, open: boolean) => {
    const icon = trigger.locator(".disclosure-chevron");
    await expect(icon).toHaveCount(1);
    await expect(icon.locator("path")).toHaveAttribute("d", "m4 6 4 4 4-4");
    await expect(icon).toHaveCSS("transform", open ? "matrix(-1, 0, 0, -1, 0, 0)" : "none");
    const bounds = await trigger.boundingBox();
    const arrow = await icon.boundingBox();
    if (!bounds || !arrow) throw new Error("Missing disclosure control");
    expect(bounds.x + bounds.width - (arrow.x + arrow.width)).toBeLessThanOrEqual(16);
  };

  const providers = page.locator(".provider-list > summary");
  const failure = page.locator(".provider-failure > summary");
  await expect(providers).toHaveCSS("list-style-type", "none");
  const chain = page.locator(".chain-button");
  await assertChevron(chain, false);
  await chain.press("Enter");
  await expect(chain).toHaveAttribute("aria-expanded", "true");
  await assertChevron(chain, true);
  await page.keyboard.press("Escape");
  await assertChevron(chain, false);

  for (const disclosure of [providers, failure]) {
    await assertChevron(disclosure, false);
    await disclosure.press("Enter");
    await assertChevron(disclosure, true);
    if (disclosure !== providers) {
      await disclosure.press("Enter");
      await assertChevron(disclosure, false);
    }
  }
  await providers.press("Enter");
  await assertChevron(providers, false);

  const token = page.getByRole("combobox", { name: "From token" });
  const tokenPicker = page.locator(".token-input-field").filter({ has: token });
  await assertChevron(tokenPicker, false);
  await token.fill("eth");
  await expect(page.getByRole("option").first()).toBeVisible();
  await expectVisibleControls(page);
  await assertChevron(tokenPicker, true);
  await token.press("Escape");
  await assertChevron(tokenPicker, false);
});

test("fits supported chain names on one line at phone widths", async ({ page }) => {
  await fixture(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const chain = page.locator(".chain-button");
  for (const name of ["Ethereum", "Avalanche", "Optimism", "Arbitrum", "Polygon", "Base", "BSC"]) {
    if (name !== "Ethereum") {
      await chain.click();
      await page.getByRole("option", { name: new RegExp(`^${name} `) }).click();
    }
    await expect(chain).toHaveAccessibleName(name);
    for (const width of [376, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      const fits = await chain.locator(".chain-button-text").evaluate((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return (
          range.getClientRects().length === 1 &&
          label.scrollWidth <= label.clientWidth &&
          document.documentElement.scrollWidth <= innerWidth
        );
      });
      expect(fits, `${name} at ${width}px`).toBe(true);
    }
  }
});

test("filters the chain dropdown immediately and keeps it inside a short viewport", async ({
  page,
  hasTouch,
}) => {
  await page.setViewportSize({ width: hasTouch ? 320 : 860, height: 440 });
  await fixture(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const chain = page.getByRole("button", { name: /^(Ethereum|Base|Arbitrum)$/ });
  const search = page.getByRole("combobox", { name: "Search chains" });
  const dropdown = page.getByRole("listbox", { name: "Supported chains" });
  const compare = page.getByRole("button", { name: "Compare Quotes", exact: true });
  await expect(compare).toBeEnabled();

  for (const [name, id, query] of [
    ["Base", "8453", "8453"],
    ["Arbitrum", "42161", "arbi"],
  ]) {
    await expect(chain).toBeInViewport({ ratio: 1 });
    const scrollY = await page.evaluate(() => window.scrollY);
    const position = await compare.boundingBox();
    if (hasTouch) await chain.tap();
    else await chain.click();
    await expect(search).toBeFocused();
    await expect(dropdown.getByRole("option")).toHaveCount(7);
    await expect(page.locator(".chain-selector .dropdown-panel")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowUp");
    const last = dropdown.getByRole("option").last();
    await expect(last).toBeInViewport({ ratio: 0.97 });
    await expect(search).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    expect(await compare.boundingBox()).toEqual(position);
    await page.keyboard.type(query);
    const option = dropdown.getByRole("option", { name: `${name} (${id})`, exact: true });
    await expect(dropdown.getByRole("option")).toHaveCount(1);
    if (hasTouch) await option.tap();
    else await page.keyboard.press("Enter");
    await expect(chain).toHaveAccessibleName(name);
    await expect(dropdown).toBeHidden();
  }

  await chain.click();
  await page.keyboard.type("8453");
  await page.keyboard.press("Tab");
  await expect(dropdown).toBeHidden();
  await expect(chain).toHaveAccessibleName("Arbitrum");
});

test("both token dropdowns filter immediately from the selected label", async ({
  page,
  hasTouch,
}) => {
  await fixture(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);

  for (const [label, listLabel, query, symbol] of [
    ["From token", "Sell tokens", "wrapped", "WETH"],
    ["To token", "Receive tokens", "usd coin", "USDC"],
  ]) {
    const input = page.getByRole("combobox", { name: label });
    const list = page.getByRole("listbox", { name: listLabel });
    if (hasTouch) await input.tap();
    else await input.click();
    await expect(input).toBeFocused();
    await expect(list.getByRole("option").first()).toBeVisible();
    await page.keyboard.type(query);
    await expect(input).toHaveValue(query);
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(
      list.locator(".autocomplete-identity > .autocomplete-symbol:first-child")
    ).toHaveText(symbol);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue(symbol);
    await expect(list).toBeHidden();
    const field = page.locator(".token-input-field").filter({ has: input });
    await expect(field.locator(".token-name:first-child")).toBeVisible();
  }

  const input = page.getByRole("combobox", { name: "To token" });
  await input.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await input.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(input).toHaveValue("USDC");
});

for (const theme of ["light", "dark"] as const) {
  test(`shows a readable ENS link in ${theme} mode`, async ({ page }) => {
    await fixture(page);
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 320, height: 844 });
    await installWallet(page, 1, SENDER, async () => "0x0", true);
    const resolver = mainnet.contracts.ensUniversalResolver.address;
    const result = encodeFunctionResult({
      abi: parseAbi([
        "function reverseWithGateways(bytes, uint256, string[]) view returns (string, address, address)",
      ]),
      result: ["flashprofits.eth", resolver, resolver],
    });
    await page.route(mainnet.rpcUrls.default.http[0], (route) => {
      const { id } = route.request().postDataJSON();
      return route.fulfill({ json: { jsonrpc: "2.0", id, result } });
    });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
    const link = page.getByRole("link", { name: "flashprofits.eth", exact: true });
    await expect(link).toHaveAttribute("href", `https://etherscan.io/address/${SENDER}`);
    await expect(link).toHaveCSS("font-size", "16px");
    await expect(link).toBeInViewport({ ratio: 1 });
    const accent = await page
      .getByRole("button", { name: "Exact Input" })
      .evaluate((button) => getComputedStyle(button).backgroundColor);
    await expect(link).toHaveCSS("color", accent);
    expect(
      await link.locator("span").evaluate((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getClientRects().length;
      })
    ).toBe(1);
  });

  test(`retro trade form and settings work in ${theme} mode`, async ({ page }, info) => {
    await fixture(page);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
    await expect(page).toHaveTitle("Swap Anything");
    await expect(page.getByRole("heading", { name: "Swap Anything", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Compare Quotes", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Compare Quotes", exact: true }).click();
    await expect(page.getByRole("group", { name: "Quote from curve", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    await expectVisibleControls(page);
    const actions = await page.locator(".trade-button:visible:not(:hover)").evaluateAll((buttons) =>
      buttons.map((button) => {
        const style = getComputedStyle(button);
        return {
          primary: button.matches(".btn-primary, [aria-pressed=true]"),
          appearance: [style.backgroundColor, style.color, style.border, style.fontWeight],
          height: button.getBoundingClientRect().height,
          fits: button.scrollWidth <= button.clientWidth,
        };
      })
    );
    for (const primary of [true, false]) {
      const group = actions.filter((button) => button.primary === primary);
      expect(group.length).toBeGreaterThanOrEqual(2);
      for (const button of group) {
        expect(button.appearance).toEqual(group[0]?.appearance);
        expect(button.height).toBe(44);
        expect(button.fits).toBe(true);
      }
    }
    const input = page.locator("#sell-amount");
    const panel = page.locator(".amount-group").first();
    const background = await panel.evaluate((el) => getComputedStyle(el).backgroundColor);
    const border = await panel.evaluate((el) => getComputedStyle(el).borderColor);
    for (const field of [input, panel.locator(".token-input-field")]) {
      await expect(field).not.toHaveCSS("background-color", background);
      await expect(field).not.toHaveCSS("outline-color", border);
    }
    await page.screenshot({ path: info.outputPath(`trade-${theme}.png`), fullPage: true });
    await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Select wallet provider" })).toBeVisible();
    await expectVisibleControls(page);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Open settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(
      settings.getByText("Enabled lists update once per day while this page is open.")
    ).toBeVisible();
    await expect(settings.getByRole("button", { name: "Close settings" })).toBeFocused();
    await expectVisibleControls(page);
    await page.keyboard.press("Shift+Tab");
    await expect(settings.getByRole("link", { name: "Read Flashbots Protect docs" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(settings.getByRole("button", { name: "Close settings" })).toBeFocused();
    await settings.getByRole("button", { name: "Refresh token lists" }).click();
    await expect(settings.getByText(/Last list update:/)).toBeVisible();
    await page.screenshot({ path: info.outputPath(`settings-${theme}.png`), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    expect(await page.locator("#sell-amount").inputValue()).toBe("100");
  });
}

test("sets the Flashprofits hop limit with touch controls, keyboard, and direct entry", async ({
  page,
}) => {
  await fixture(page);
  const quoteRequest = (hops: number) =>
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === "/api/quote" && url.searchParams.get("maxHops") === String(hops);
    });
  const initial = quoteRequest(3);
  await page.goto("/?chainId=1&from=" + FROM + "&to=" + TO + "&amount=100");
  await initial;
  await page.getByRole("button", { name: "Open settings" }).click();

  const settings = page.getByRole("dialog", { name: "Settings" });
  const decrease = settings.getByRole("button", { name: "Decrease hop limit" });
  const increase = settings.getByRole("button", { name: "Increase hop limit" });
  const slider = settings.getByRole("slider", { name: "Hop limit slider" });
  const number = settings.getByRole("textbox", { name: "Maximum hops" });
  await expect(slider).toHaveValue("3");
  await expect(number).toHaveValue("3");
  const positions = () =>
    Promise.all([decrease, slider, number, increase].map((control) => control.boundingBox()));
  const before = await positions();
  const [left, track, field, right] = before;
  if (!left || !track || !field || !right) throw new Error("Hop limit controls must be visible.");
  for (const position of [left, track, field, right])
    expect(position.height).toBeGreaterThanOrEqual(44);
  expect(left.x).toBeLessThan(track.x);
  expect(field.x).toBeLessThan(right.x);
  expect(right.x + right.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));

  const release = deferred<boolean>();
  await page.route(
    (url) => url.pathname === "/api/quote" && url.searchParams.get("maxHops") === "2",
    async (route) => {
      await release.promise;
      await route.fallback();
    }
  );
  const lower = quoteRequest(2);
  try {
    await decrease.click();
    await lower;
    expect(await positions()).toEqual(before);
  } finally {
    release.resolve(true);
  }
  await expect(number).toHaveValue("2");
  await increase.click();
  await expect(number).toHaveValue("3");
  await slider.press("Home");
  await expect(number).toHaveValue("1");
  await expect(decrease).toBeDisabled();
  await increase.click();
  await expect(slider).toHaveValue("2");

  for (const invalid of ["", "0", "9", "3.5", "1e0"]) {
    await number.fill(invalid);
    await number.press("Enter");
    await expect(number).toHaveAttribute("aria-invalid", "true");
    await expect(settings.getByText("Enter a whole number from 1 to 8.")).toBeVisible();
    await expect(slider).toHaveValue("2");
  }

  await number.fill("8");
  const maximum = quoteRequest(8);
  await number.press("Tab");
  await maximum;
  await expect(slider).toHaveValue("8");
  await expect(increase).toBeDisabled();

  const restored = quoteRequest(8);
  await page.reload();
  await restored;
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(number).toHaveValue("8");
});

for (const injected of [false, true]) {
  test(`embedded wallet menu supports regular wallets (injected: ${injected})`, async ({
    page,
  }) => {
    await fixture(page);
    if (injected) await installWallet(page, 1, SENDER, async () => "0x0");
    await page.route("**/test-host", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <iframe title="Trade app" src="/?chainId=1&amp;from=${FROM}&amp;to=${TO}&amp;amount=100"></iframe>`,
      })
    );
    await page.goto("/test-host");
    const app = page.frameLocator('iframe[title="Trade app"]');
    await expect(
      app.getByRole("button", { name: "Connect wallet for gas estimates", exact: true })
    ).toBeVisible();
    await app
      .getByRole("form", { name: "Swap", exact: true })
      .getByRole("button", { name: "Connect wallet", exact: true })
      .click();
    const providers = app.getByRole("list", { name: "Available wallet providers" });
    await expect(providers.getByRole("button")).toHaveCount(injected ? 1 : 0);
    if (injected) {
      await providers.getByRole("button", { name: "Connect with Local fork wallet" }).click();
      await expect(app.getByRole("link", { name: SENDER, exact: true })).toHaveAttribute(
        "href",
        `https://etherscan.io/address/${SENDER}`
      );
    } else {
      await expect(
        providers.getByText(
          "No wallets detected. Install a browser wallet extension to get started."
        )
      ).toBeVisible();
    }
  });
}

test("native ETH precedes WETH and survives missing token lists", async ({ page }) => {
  await fixture(page);
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  await page.getByRole("combobox", { name: "From token", exact: true }).fill("eth");
  const options = page.getByRole("option");
  await expect(options.first()).toContainText("ETH");
  await expect(options.first()).toContainText("Native");
  await expect(options.filter({ hasText: "WETH" })).toBeVisible();
  await options.first().click();
  await expect(page.getByRole("combobox", { name: "From token", exact: true })).toHaveValue("ETH");
  await expect(page).toHaveURL(/from=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE/);
  await page.route("**/api/tokenlist", (route) =>
    route.fulfill({ json: { tokens: [], tokenlists: [] } })
  );
  await page.reload();
  await expect(page.getByRole("combobox", { name: "From token", exact: true })).toHaveValue("ETH");
});
