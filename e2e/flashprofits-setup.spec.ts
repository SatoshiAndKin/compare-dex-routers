import { expect, test } from "@playwright/test";
import { encodeAbiParameters, keccak256, toFunctionSelector } from "viem";
import { FROM, ROUTER, SENDER, TO } from "../packages/frontend/src/__tests__/quote-fixture.js";
import { fixture } from "./fixtures.js";
import { installWallet } from "./wallet.js";

const interpreter = "0x1111111111111111111111111111111111111111";
const legacyFlashAccount = "0x2222222222222222222222222222222222222222";
const executor = "0x3333333333333333333333333333333333333333";
const code = "0xabcd";
const hash = `0x${"a".repeat(64)}`;

test("refreshes Flashprofits contracts without changing the connected wallet", async ({ page }) => {
  let refreshes = 0;
  const walletMutations: string[] = [];
  await fixture(page);
  await page.route("**/api/flashprofits/wallet-contracts/refresh", async (route) => {
    expect(route.request().method()).toBe("POST");
    refreshes++;
    await route.fulfill({ status: refreshes === 1 ? 503 : 200, json: {} });
  });
  await installWallet(page, 1, SENDER, async (method, params) => {
    if (method.includes("sign") || method === "eth_sendTransaction") {
      walletMutations.push(method);
    }
    if (method === "eth_getCode" && params[0] === SENDER) {
      return `0xef0100${legacyFlashAccount.slice(2)}`;
    }
    return "0x0";
  });
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await page.getByRole("button", { name: "Connect with Local fork wallet" }).click();
  await page.getByRole("button", { name: "Open settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const refresh = dialog.getByRole("button", { name: "Refresh Flashprofits contracts" });
  await expect(dialog.getByRole("button", { name: "Upgrade Flash Account" })).toHaveCount(0);
  await refresh.click();
  await expect(dialog.getByText("Could not refresh Flashprofits contracts.")).toBeVisible();
  await refresh.click();
  await expect(dialog.getByText("Flashprofits contracts updated.")).toBeVisible();
  await expect(dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).resolves.toBe(true);
  expect(refreshes).toBe(2);
  expect(walletMutations).toEqual([]);
});

test("reviews Future Routing setup without an unverified price and resumes deployment", async ({
  page,
}) => {
  let step = 0;
  let transactions = 0;
  await fixture(page, (comparison) => {
    const alternatives = comparison.quotes[0];
    if (!alternatives) throw new Error("Missing fixture quote");
    const nordstern = { ...alternatives, provider: "nordstern", trade_value_usd: "99.95" };
    const highs = {
      ...alternatives,
      provider: "Future Routing",
      output_amount: "100.25",
      trade_value_usd: "100.25",
      output_amount_raw: "100250000",
      gas_cost_native: null,
      net_value_native: null,
      setup_gas_cost_native: step < 2 ? "0.000531052956694" : null,
      setup_gas_cost_usd: step === 0 ? "1.2745270961" : null,
    };
    if (step < 2) {
      highs.execution = null;
      highs.simulation_status = "not_run";
      if (highs.sender)
        highs.wallet_setup = {
          to: ROUTER,
          data: "0x1234",
          contract:
            step === 0
              ? {
                  kind: "shared",
                  label: "AmountFlow interpreter",
                  address: interpreter,
                  code_hash: keccak256(code),
                  deployer_code_hash: keccak256(code),
                }
              : { kind: "executor", address: executor, interpreter },
        };
    }
    comparison.quotes = [nordstern, highs];
  });
  await installWallet(
    page,
    1,
    SENDER,
    async (method, params) => {
      switch (method) {
        case "eth_getCode":
          if (params[0] === SENDER) return `0xef0100${legacyFlashAccount.slice(2)}`;
          if (params[0] === legacyFlashAccount) return "0x01";
          if (params[0] === interpreter) return step > 0 ? code : "0x";
          if (params[0] === executor) return step > 1 ? code : "0x";
          return code;
        case "eth_call": {
          const { data } = params[0] as { data: string };
          if (data === toFunctionSelector("owner()"))
            return encodeAbiParameters([{ type: "address" }], [SENDER]);
          if (data === toFunctionSelector("interpreter()"))
            return encodeAbiParameters([{ type: "address" }], [interpreter]);
          return "0x" + "0".repeat(56) + "5f5e100".padStart(8, "0");
        }
        case "eth_getBalance":
          return "0x8ac7230489e80000";
        case "eth_gasPrice":
        case "eth_estimateGas":
          return "0x1";
        case "eth_sendTransaction":
          expect(params[0]).toMatchObject({ to: ROUTER });
          expect(params[0]).not.toHaveProperty("authorizationList");
          transactions++;
          return hash;
        case "eth_getTransactionReceipt":
          step = transactions;
          return { status: "0x1" };
        default:
          throw new Error(`Unexpected wallet method: ${method}`);
      }
    },
    true
  );
  await page.goto(`/?chainId=1&from=${FROM}&to=${TO}&amount=100`);
  const region = page.getByRole("region", { name: "Selected DEX route" });
  const deploy = region.getByRole("button", { name: "Deploy and set up Flashprofits" });
  const swap = region.getByRole("button", { name: "Execute swap" });
  const review = page.getByRole("button", { name: "Review wallet setup" });
  const openSetup = async () => {
    await page.getByText(/Provider results and failures/).click();
    await review.click();
    await expect(region.locator("#selected-dex-actions")).toBeFocused();
  };

  await expect(
    region.getByRole("group", { name: "Quote from nordstern", exact: true })
  ).toBeVisible();
  const dex = page.getByRole("region", { name: "DEX router quotes" });
  await expect(dex.locator(".amounts > strong")).toHaveText("99.95 USDT");
  await expect(page.getByText("100.25 USDT")).toHaveCount(0);
  await openSetup();
  await expect(
    region.getByRole("group", { name: "Quote from Future Routing", exact: true })
  ).toBeVisible();
  await expect(region.getByText(/Next: deploy the AmountFlow interpreter/)).toContainText(
    "Next step gas estimate: 0.000531052956694 ETH (≈$1.27)."
  );
  await expect(swap).toHaveCount(0);

  await page.evaluate(() => {
    (
      window as unknown as { testWallet: { rejectNextTransaction(): void } }
    ).testWallet.rejectNextTransaction();
  });
  await deploy.click();
  await expect(page.getByText(/Flashprofits setup canceled/)).toBeVisible();
  expect(transactions).toBe(0);
  await deploy.click();
  await expect(region.getByText(/Next: create your wallet executor/)).toContainText(
    "Next step gas estimate: 0.000531052956694 ETH."
  );
  expect(transactions).toBe(1);

  await page.reload();
  await expect(
    region.getByRole("group", { name: "Quote from nordstern", exact: true })
  ).toBeVisible();
  await openSetup();
  await expect(region.getByText(/Next: create your wallet executor/)).toBeVisible();
  await expect(swap).toHaveCount(0);
  await deploy.click();
  await expect(swap).toBeVisible();
  expect(transactions).toBe(2);
});
