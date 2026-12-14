import { test, expect } from "@playwright/test";
import { formatEther, toHex, zeroAddress } from "viem";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";
import { SENDER, deferred } from "../packages/frontend/src/__tests__/quote-fixture.js";

const native = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const wrapped = "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270";
const hash = `0x${"a".repeat(64)}`;

test("wraps and unwraps POL with a stable action and no trade quote", async ({ page }) => {
  await fixture(page);
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        nativeAssets: {
          137: { chainId: 137, address: native, symbol: "POL", name: "POL", decimals: 18, wrapped },
        },
      },
    })
  );
  const quoteRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/quote") quoteRequests.push(request.url());
  });
  const estimateStarted = deferred<undefined>();
  const releaseEstimate = deferred<undefined>();
  const sent: unknown[] = [];
  const balance = 5n * 10n ** 18n;
  const max = balance - 36000n;
  let delayEstimate = false;

  await installWallet(
    page,
    137,
    SENDER,
    async (method, params) => {
      switch (method) {
        case "eth_getBalance":
        case "eth_call":
          return toHex(balance);
        case "eth_getCode":
          return "0x6000";
        case "eth_estimateGas":
          if (delayEstimate) {
            estimateStarted.resolve(undefined);
            await releaseEstimate.promise;
          }
          return toHex(30000n);
        case "eth_gasPrice":
          return "0x1";
        case "eth_sendTransaction":
          sent.push(params[0]);
          return hash;
        case "eth_getTransactionReceipt":
          return { status: "0x1" };
        default:
          throw new Error(`Unexpected wallet method ${method}`);
      }
    },
    true
  );

  await page.goto(`/?chainId=137&from=${zeroAddress}&to=${wrapped}&amount=1.25`);
  const wrap = page.getByRole("button", { name: "Wrap POL", exact: true });
  await expect(page.getByRole("link", { name: SENDER, exact: true })).toHaveAttribute(
    "href",
    `https://polygonscan.com/address/${SENDER}`
  );
  await expect(page.getByRole("spinbutton", { name: "YOU RECEIVE WPOL" })).toHaveValue("1.25");

  await page.getByRole("button", { name: "From token balance" }).click();
  await expect(page.getByRole("spinbutton", { name: "YOU SEND POL" })).toHaveValue(
    formatEther(max)
  );
  await expect(wrap).toBeEnabled();
  const before = await wrap.boundingBox();
  delayEstimate = true;
  try {
    await wrap.click();
    await estimateStarted.promise;
    await expect(wrap).toBeDisabled();
    expect(await wrap.boundingBox()).toEqual(before);
    expect(sent).toEqual([]);
  } finally {
    releaseEstimate.resolve(undefined);
  }
  await expect(page.getByRole("status").filter({ hasText: "Wrap confirmed" })).toBeVisible();

  await page.getByRole("button", { name: "Swap tokens", exact: true }).click();
  await page.getByRole("button", { name: "Unwrap WPOL", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Unwrap confirmed" })).toBeVisible();
  expect(sent).toEqual([
    expect.objectContaining({ to: wrapped, data: "0xd0e30db0", value: toHex(max) }),
    expect.objectContaining({
      to: wrapped,
      data: `0x2e1a7d4d${max.toString(16).padStart(64, "0")}`,
      value: "0x0",
    }),
  ]);
  expect(quoteRequests).toEqual([]);
});
