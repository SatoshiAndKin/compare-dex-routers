import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test, expect } from "@playwright/test";
import swaggerPackage from "swagger-ui-dist/package.json" with { type: "json" };
import { docsAssets, docsAssetUrl } from "../packages/api/src/docs-assets.js";

const apiOrigin = process.env.CDR_E2E_API_ORIGIN ?? "http://127.0.0.1:3120";
const require = createRequire(import.meta.url);
const assets = [
  { ...docsAssets.css, contentType: "text/css" },
  { ...docsAssets.js, contentType: "application/javascript" },
].map((asset) => ({
  ...asset,
  body: readFileSync(require.resolve(`swagger-ui-dist/${asset.file}`)),
}));

test.beforeAll(() => {
  expect(swaggerPackage.version).toBe(docsAssets.version);
});

test.beforeEach(async ({ page, baseURL }) => {
  const localOrigins = new Set([new URL(apiOrigin).origin, baseURL && new URL(baseURL).origin]);
  // verify:cdn compares the live CDN bytes against the package and SRI hashes.
  // Keep browser rendering and SRI tests independent of CDN availability.
  await page.route(
    (url) => !localOrigins.has(url.origin),
    (route) => route.abort()
  );
  for (const { file, contentType, body } of assets) {
    await page.route(docsAssetUrl(file), (route) =>
      route.fulfill({
        contentType,
        body,
        headers: { "access-control-allow-origin": "*" },
      })
    );
  }
});

for (const [label, prefix] of [
  ["the direct API endpoint", apiOrigin],
  ["the frontend proxy", "/api"],
]) {
  test(`Swagger sends requests through ${label}`, async ({ page, baseURL }) => {
    const url = new URL(`${prefix}/docs`, baseURL);
    const document = await page.request.get(url.href);
    expect(document.ok()).toBe(true);
    const html = await document.text();
    expect(html).toContain(
      `src="${docsAssetUrl(docsAssets.js.file)}" integrity="${docsAssets.js.integrity}"`
    );
    expect(html).toContain(
      `href="${docsAssetUrl(docsAssets.css.file)}" integrity="${docsAssets.css.integrity}"`
    );

    await page.goto(url.href);
    await expect(page.locator(".swagger-ui .info .title")).toContainText("Compare DEX Routers");
    const health = page.locator("#operations-default-getHealth");
    await health.locator("button.opblock-summary-control").press("Enter");
    await health.getByRole("button", { name: "Try it out" }).press("Enter");
    const execute = health.getByRole("button", { name: "Execute", exact: true });
    await expect(execute).toBeEnabled();
    const [response] = await Promise.all([
      page.waitForResponse(new URL("./health", url).href),
      execute.press("Enter"),
    ]);
    expect(response.status()).toBe(200);
  });
}

test("the browser refuses changed CDN JavaScript", async ({ page }) => {
  let intercepted = false;
  await page.route(docsAssetUrl(docsAssets.js.file), (route) => {
    intercepted = true;
    return route.fulfill({
      status: 200,
      contentType: "application/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: "globalThis.compromisedCdnExecuted = true;",
    });
  });
  await page.goto("/api/docs");
  expect(intercepted).toBe(true);
  expect(await page.evaluate(() => "compromisedCdnExecuted" in globalThis)).toBe(false);
  await expect(page.locator(".swagger-ui")).toHaveCount(0);
});
