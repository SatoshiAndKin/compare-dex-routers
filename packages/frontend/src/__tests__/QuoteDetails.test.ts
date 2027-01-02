import { makeQuote, FROM, TO, ROUTER } from "./quote-fixture.js";
import { render } from "@testing-library/svelte";
import { afterEach, describe, it, expect, vi } from "vitest";
import QuoteDetails from "../lib/components/QuoteDetails.svelte";

import { preferencesStore } from "../lib/stores/preferencesStore.svelte.js";

const mockCurveQuote = makeQuote({
  provider: "curve",
  output_amount: "99.98",
  output_amount_raw: "99980000",
  gas_cost_native: "0.003",
  route: {
    nodes: [
      { address: FROM, symbol: "USDC" },
      { address: TO, symbol: "USDT" },
    ],
    edges: [
      {
        source: FROM,
        target: TO,
        key: "pool1",
        value: 1,
        address: "0x0000000000000000000000000000000000000001",
      },
    ],
  },
});

const pool = "0x0000000000000000000000000000000000000001";
const spender = "0x3333333333333333333333333333333333333333";
const executor = "0x4444444444444444444444444444444444444444";

afterEach(() => vi.restoreAllMocks());

describe("QuoteDetails", () => {
  it("shows full explorer links for tokens, the router, spender and the pool", () => {
    const quote = makeQuote({
      ...mockCurveQuote,
      execution: {
        to: ROUTER,
        data: "0xabcdef",
        value: "0",
        approval: { token: FROM, spender },
      },
    });
    const view = render(QuoteDetails, { props: { quote } });
    for (const address of [FROM, TO, ROUTER, pool, spender]) {
      const link = view.getByRole("link", { name: address });
      expect(link).toHaveAttribute("href", `https://etherscan.io/address/${address}`);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(view.getByText("USDC → USDT · Pool 1")).toBeVisible();
    expect(view.getByText("Approval spender")).toBeVisible();
    expect(view.getByText("Sell · USDC · Approval token")).toBeVisible();
    expect(view.queryByText("0xabcdef")).toBeNull();
    expect(view.queryByText("100000000")).toBeNull();
  });

  it("uses the quote chain and the configured explorer for wallet setup contracts", () => {
    const preferences = vi
      .spyOn(preferencesStore, "getExplorerUrl")
      .mockReturnValue("https://explorer.example");
    const quote = makeQuote({
      chainId: 8453,
      execution: null,
      wallet_setup: {
        to: ROUTER,
        data: "0x1234",
        contract: { kind: "executor", address: executor, code_hash: `0x${"a".repeat(64)}` },
      },
    });
    const view = render(QuoteDetails, { props: { quote } });
    expect(preferences).toHaveBeenCalledWith(8453);
    for (const address of [ROUTER, executor, spender]) {
      expect(view.getByRole("link", { name: address })).toHaveAttribute(
        "href",
        `https://explorer.example/address/${address}`
      );
    }
  });

  it("keeps native assets and unknown chains readable without broken links", () => {
    const quote = makeQuote({
      chainId: 999999,
      from: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
      from_symbol: "ETH",
      execution: null,
    });
    const view = render(QuoteDetails, { props: { quote } });
    expect(view.getByText("Native token")).toBeVisible();
    expect(view.getByText(TO)).toBeVisible();
    expect(view.queryByRole("link")).toBeNull();
  });

  it("shows only the simulated output when the provider quoted a different amount", () => {
    const view = render(QuoteDetails, {
      props: { quote: makeQuote({ quoted_output_amount: "100" }) },
    });
    expect(view.getByText("Simulated 99.95 USDT")).toBeVisible();
    expect(view.queryByText(/Quoted 100 USDT/)).toBeNull();
    expect(view.getByText("$4.80")).toBeVisible();
    expect(view.getByText("Simulation passed. Wallet checks required.")).toBeVisible();
  });
});
