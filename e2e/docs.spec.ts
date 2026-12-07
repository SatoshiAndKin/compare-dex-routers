import { test, expect } from "@playwright/test";
import { docsAssets, docsAssetUrl } from "../packages/api/src/docs-assets.js";

for (const base of ["http://127.0.0.1:3120", "http://127.0.0.1:5180/api"]) {
  test(`Swagger sends requests to ${base}`, async ({ page }) => {
    const url = `${base}/docs`;
    const document = await page.request.get(url);
    expect(document.ok()).toBe(true);
    const html = await document.text();
    expect(html).toContain(
      `src="${docsAssetUrl(docsAssets.js.file)}" integrity="${docsAssets.js.integrity}"`
    );
    expect(html).toContain(
      `href="${docsAssetUrl(docsAssets.css.file)}" integrity="${docsAssets.css.integrity}"`
    );

    await page.goto(url);
    await expect(page.locator(".swagger-ui .info .title")).toContainText("Compare DEX Routers");
    const health = page.locator("#operations-default-getHealth");
    await health.locator("button.opblock-summary-control").press("Enter");
    await health.getByRole("button", { name: "Try it out" }).press("Enter");
    const execute = health.getByRole("button", { name: "Execute", exact: true });
    await expect(execute).toBeEnabled();
    const [response] = await Promise.all([
      page.waitForResponse(`${base}/health`),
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
