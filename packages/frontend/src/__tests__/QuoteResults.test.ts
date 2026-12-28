import { cleanup, render, fireEvent, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QuoteResults from "../lib/components/QuoteResults.svelte";
import { comparisonStore as store } from "../lib/stores/comparisonStore.svelte.js";
import { walletStore } from "../lib/stores/walletStore.svelte.js";
import { makeComparison, makeQuote, SENDER } from "./quote-fixture.js";
import { tick } from "svelte";
import { balanceStore } from "../lib/stores/balanceStore.svelte.js";
import { transactionStore } from "../lib/stores/transactionStore.svelte.js";
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../lib/api.js", () => ({ apiClient: { GET: get } }));
beforeEach(() => {
  get.mockReset().mockResolvedValue({ data: { status: "unavailable", reason: "No market" } });
  store.invalidate();
  store.mode = "exactIn";
  transactionStore.busy = false;
  balanceStore.clear();
  walletStore.address = null;
  walletStore.provider = null;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe("provider results", () => {
  it("shows one missing-price warning for the trade and clears it after a refresh", async () => {
    store.quotes = [
      makeQuote({ defillama_price_check: null }),
      makeQuote({ provider: "curve", defillama_price_check: undefined }),
    ];
    store.recommendation = "0x";
    const view = render(QuoteResults);
    expect(view.getByRole("alert")).toHaveTextContent("DeFiLlama price check unavailable");
    store.isLoading = true;
    await tick();
    expect(view.getByRole("alert")).toBeVisible();
    store.quotes = [makeQuote(), makeQuote({ provider: "curve", defillama_price_check: null })];
    store.isLoading = false;
    await tick();
    expect(view.queryByRole("alert")).toBeNull();
    store.selectProvider("curve");
    await tick();
    expect(view.getByRole("alert")).toHaveTextContent("DeFiLlama price check unavailable");
  });

  it.each(["exactIn", "exactOut"] as const)(
    "keeps unsimulated %s prices visible and blocks actions until a verified refresh",
    async (mode) => {
      vi.spyOn(transactionStore, "refreshChecks").mockResolvedValue();
      walletStore.address = SENDER;
      walletStore.chainId = 1;
      walletStore.provider = { request: vi.fn() };
      const pending = makeQuote({
        mode,
        execution: null,
        simulation_status: "not_run",
        simulation_reason:
          "Insufficient USDC balance. Fund your wallet and refresh to simulate this route.",
      });
      get.mockResolvedValueOnce({
        data: makeComparison({
          quotes: [pending],
          mode,
          recommendation: null,
          recommendation_basis: "none",
        }),
        response: new Response(),
      });
      await store.compare(
        {
          chainId: pending.chainId,
          from: pending.from,
          to: pending.to,
          amount: pending.amount,
          slippageBps: pending.slippage_bps,
          mode,
          sender: SENDER,
        },
        { read: () => 0n, decimals: 6 }
      );
      const view = render(QuoteResults);
      expect(view.container.querySelector(".quote-card")).toHaveTextContent("Quote only");
      expect(view.container.querySelector(".quote-card")).toHaveTextContent(
        "Not simulated. Insufficient USDC balance."
      );
      expect(view.queryByRole("button", { name: "Execute swap" })).toBeNull();
      expect(view.queryByText("Connect your wallet to swap.")).toBeNull();
      // A frontend balance update does not verify the retained quote.
      balanceStore.from = { status: "ready", raw: 100000000n, decimals: 6 };
      store.isLoading = true;
      await tick();
      expect(view.container.querySelector(".quote-card")).toHaveTextContent("Not simulated.");
      expect(view.getByRole("status", { name: "Quote loading status" })).toHaveTextContent(
        "Refreshing…"
      );
      expect(view.queryByRole("button", { name: "Execute swap" })).toBeNull();
      store.quotes = [makeQuote({ mode })];
      store.recommendation = "0x";
      store.isLoading = false;
      await tick();
      expect(view.container.querySelector(".quote-results")).toHaveTextContent(
        "Simulation passed. Wallet checks required."
      );
      expect(view.queryByText(/Not simulated/)).toBeNull();
      expect(view.getByRole("button", { name: "Execute swap" })).toBeDisabled();
    }
  );
  it("shows the no-route warning for indicative DEX prices", () => {
    const quote = makeQuote({ simulation_status: "not_run", execution: null });
    vi.spyOn(store, "venuePricesStale", "get").mockReturnValue(false);
    const { chainId, from, to, amount, slippage_bps: slippageBps, mode } = quote;
    store.params = { chainId, from, to, amount, slippageBps, mode };
    store.quotes = [quote];

    const view = render(QuoteResults);
    const status = view.getByRole("status", { name: "Quote loading status" });
    expect(status).toHaveTextContent("No verified route");
  });
  it("shows one recommended route and an expandable provider list without tabs", () => {
    store.quotes = [makeQuote(), makeQuote({ provider: "curve" })];
    store.recommendation = "0x";
    const view = render(QuoteResults);
    expect(view.queryAllByRole("tab")).toEqual([]);
    expect(view.getByRole("button", { name: "About DEX prices and route details" })).toBeVisible();
    expect(view.container.querySelectorAll(".quote-card")).toHaveLength(1);
    expect(view.container.querySelector(".quote-results")).toHaveTextContent(
      "Simulation passed. Wallet checks required."
    );
    expect(view.container.querySelector("details.provider-list")?.hasAttribute("open")).toBe(false);
  });
  it("puts the positive-slippage warning next to best price and on provider rows", async () => {
    store.quotes = [
      makeQuote({ provider: "nordstern" }),
      makeQuote({ provider: "kyberswap" }),
      makeQuote({ provider: "velora" }),
      makeQuote({ provider: "lifi" }),
      makeQuote({ provider: "0x" }),
      makeQuote({ provider: "curve" }),
    ];
    store.recommendation = "nordstern";
    const { chainId, from, to, amount, slippage_bps: slippageBps, mode } = makeQuote();
    store.params = { chainId, from, to, amount, slippageBps, mode };
    const view = render(QuoteResults);
    const selectedRoute = view.getByRole("region", { name: "Selected DEX route" });
    expect(
      within(selectedRoute).getByRole("group", { name: "Quote from nordstern" })
    ).not.toHaveTextContent("nordstern");
    const dex = view.getByRole("region", { name: "DEX router quotes" });
    const best = within(dex).getByRole("button", { name: "nordstern: keeps positive slippage" });
    expect(within(dex).getByText("nordstern", { exact: true })).toBeVisible();
    expect(dex.querySelector(".venue-heading")).toContainElement(best);
    await fireEvent.click(best);
    expect(within(dex).getByText(/the router keeps the surplus/)).toBeVisible();
    await fireEvent.click(best);

    await fireEvent.click(view.getByText(/Provider results and failures/));
    const list = view.container.querySelector("details.provider-list") as HTMLElement;
    for (const [provider, label] of [
      ["nordstern", "Keeps positive slippage"],
      ["kyberswap", "May keep positive slippage"],
      ["velora", "May keep positive slippage"],
      ["lifi", "May keep positive slippage"],
      ["0x", "May keep positive slippage"],
    ] as const) {
      const row = within(list).getByRole("button", { name: `Select ${provider}` });
      expect(row).toHaveAccessibleDescription(label);
      expect(
        within(list).getByRole("button", { name: `${provider}: ${label.toLowerCase()}` })
      ).toBeVisible();
    }
    await fireEvent.click(within(list).getByRole("button", { name: "Select curve" }));
    const active = within(selectedRoute).getByRole("group", { name: "Quote from curve" });
    expect(within(dex).getByRole("heading")).toHaveTextContent("curve");
    expect(within(active).queryByText("curve", { exact: true })).toBeNull();
    expect(dex.querySelector(".amounts")).not.toHaveTextContent("nordstern");
    expect(dex.querySelector(".venue-heading .slippage-warning")).toBeNull();
    expect(within(active).queryByRole("button", { name: /positive slippage/ })).toBeNull();
    expect(store.recommendation).toBe("nordstern");
  });

  it("selects a provider without changing the server recommendation", async () => {
    store.quotes = [makeQuote(), makeQuote({ provider: "curve", output_amount: "98" })];
    store.recommendation = "0x";
    const view = render(QuoteResults);
    await fireEvent.click(view.getByText(/Provider results and failures/));
    await fireEvent.click(view.getByRole("button", { name: "Select curve" }));
    expect(store.selectedProvider).toBe("curve");
    expect(store.recommendation).toBe("0x");
    expect(view.getByRole("group", { name: "Quote from curve" })).toBeVisible();
    expect(view.getByRole("button", { name: "Select curve" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(view.getByRole("button", { name: "Use recommended route" })).toBeVisible();
    await fireEvent.click(view.getByRole("button", { name: "Use recommended route" }));
    expect(store.activeQuote?.provider).toBe("0x");
    expect(store.workflowProvider).toBeNull();
  });
  it("disables route changes while a wallet operation is pending and permits explicit workflow cancellation afterwards", async () => {
    store.quotes = [makeQuote(), makeQuote({ provider: "curve" })];
    store.recommendation = "0x";
    store.workflowProvider = "curve";
    transactionStore.busy = true;
    const view = render(QuoteResults);
    await fireEvent.click(view.getByText(/Provider results and failures/));
    expect(view.getByRole("button", { name: "Use recommended route" })).toBeDisabled();
    expect(view.getByRole("button", { name: "Select 0x" })).toBeDisabled();
    expect(view.getByRole("button", { name: "Cancel route workflow" })).toBeDisabled();
    transactionStore.busy = false;
    await tick();
    await fireEvent.click(view.getByRole("button", { name: "Cancel route workflow" }));
    expect(store.workflowProvider).toBeNull();
    expect(store.activeQuote?.provider).toBe("0x");
  });
  it.each(["exactIn", "exactOut"] as const)(
    "uses consistent %s costs in the info button and provider rows",
    async (mode) => {
      store.quotes = [
        makeQuote({
          mode,
          net_value_native: mode === "exactIn" ? "0.4976" : "0.5024",
          net_value_usd: mode === "exactIn" ? "995.2" : "1004.8",
        }),
        makeQuote({
          mode,
          provider: "curve",
          gas_cost_native: "0.003",
          gas_cost_usd: "6",
          approval_gas_cost_usd: "1.2",
          net_value_usd: mode === "exactIn" ? "994" : "1006",
          approval_gas_used: "30000",
          approval_gas_cost_native: "0.0006",
          net_value_native: mode === "exactIn" ? "0.497" : "0.503",
        }),
      ];
      store.recommendation = "0x";
      store.recommendationBasis = "gas_adjusted";
      const view = render(QuoteResults);
      const label =
        mode === "exactIn"
          ? "Estimated output value after gas"
          : "Estimated input cost including gas";
      await fireEvent.click(view.getByText(/Provider results and failures/));
      await fireEvent.click(
        view.getByRole("button", { name: "About DEX prices and route details" })
      );
      expect(view.getAllByText(`${label}:`, { exact: false })).toHaveLength(3);
      expect(
        within(view.getByRole("region", { name: "DEX router quotes" })).getByText(`${label}:`)
      ).toBeVisible();
      expect(view.getAllByText("None needed", { exact: false })).toHaveLength(2);
      for (const quote of store.quotes) {
        const row = view.getByRole("article", { name: quote.provider });
        const fixed = mode === "exactIn" ? quote.input_amount : quote.output_amount;
        const variable = mode === "exactIn" ? quote.output_amount : quote.input_amount;
        expect(row.querySelector(".provider-amounts")).not.toHaveTextContent(fixed);
        expect(row.querySelector(".provider-amounts")).toHaveTextContent(variable);
        expect(row).toHaveTextContent(
          `Simulated ${mode === "exactIn" ? "output" : "input"} value: $1,000.00`
        );
        expect(row).toHaveTextContent(
          `Estimated gas cost: ${quote.provider === "curve" ? "$6.00 (0.003 ETH)" : "$4.80 (0.0024 ETH)"}`
        );
        expect(row).toHaveTextContent(
          `${label}: ${mode === "exactIn" ? (quote.provider === "curve" ? "$994.00" : "$995.20") : quote.provider === "curve" ? "$1,006.00" : "$1,004.80"}`
        );
        expect(row).toHaveTextContent(
          `Required approval gas cost: ${quote.provider === "curve" ? "$1.20 (included above)" : "None needed"}`
        );
      }
    }
  );
  it.each(["gas", "approval", "conversion", "complete"])(
    "omits adjusted totals everywhere when raw ranking has %s data",
    async (data) => {
      store.quotes = [
        makeQuote({
          gas_cost_native: ["gas", "approval"].includes(data) ? null : "0",
          gas_cost_usd: ["gas", "approval"].includes(data) ? null : "0",
          approval_gas_used: data === "approval" ? null : "0",
          approval_gas_cost_native: data === "approval" ? null : "0",
          trade_value_native: data === "conversion" ? null : "0.5",
        }),
        makeQuote({ provider: "curve" }),
      ];
      store.recommendation = "curve";
      store.recommendationBasis = "raw_amount";
      store.selectProvider("0x");
      const view = render(QuoteResults);
      await fireEvent.click(view.getByText(/Provider results and failures/));
      await fireEvent.click(
        view.getByRole("button", { name: "About DEX prices and route details" })
      );

      expect(view.getByText(/Ranking by raw output amount/)).toBeVisible();
      expect(
        view.queryByText(/Estimated (output value after gas|input cost including gas)/)
      ).toBeNull();
      expect(view.queryByText(/Total Cost|Output After Gas/)).toBeNull();
      const row = view.getByRole("article", { name: "0x" });
      if (data === "approval")
        expect(row).toHaveTextContent("Required approval gas cost: Unavailable");
      expect(row).toHaveTextContent(
        `Estimated gas cost (excluded from ranking): ${["gas", "approval"].includes(data) ? "Unavailable" : "$0.00"}`
      );
      expect(
        within(
          view.container.querySelector(
            ".venue-heading > .info-control .info-popover"
          ) as HTMLElement
        ).getAllByText(/excluded from ranking/)
      ).toHaveLength(1);
    }
  );
  it("shows a selected provider's disappearance and its failure without switching", () => {
    store.quotes = [makeQuote()];
    store.recommendation = "0x";
    store.workflowProvider = "curve";
    store.failures = [
      {
        provider: "curve",
        stage: "simulation",
        error: {
          name: "Error",
          message: "No route for this trade",
          code: null,
          cause: null,
          details: null,
        },
      },
    ];
    const view = render(QuoteResults);
    expect(view.getByRole("alert")).toHaveTextContent("curve is unavailable");
    expect(view.queryByRole("group", { name: "Quote from 0x" })).toBeNull();
    expect(view.container.textContent).toContain("No route for this trade");
  });
});

describe("provider comparisons", () => {
  it("marks the best preview with a star and compares exact-output cost before simulation", async () => {
    const preview = {
      mode: "exactOut",
      sender: null,
      execution: null,
      simulation_status: "not_run",
      gas_cost_native: null,
      gas_cost_usd: null,
      approval_gas_used: null,
      approval_gas_cost_native: null,
    } as const;
    store.mode = "exactOut";
    store.recommendation = "velora";
    store.recommendationBasis = "raw_amount";
    store.quotes = [
      makeQuote({
        ...preview,
        provider: "velora",
        input_amount_raw: "100000000",
        trade_value_usd: "100",
      }),
      makeQuote({
        ...preview,
        provider: "curve",
        input_amount_raw: "101000000",
        trade_value_usd: "101",
      }),
    ];
    const view = render(QuoteResults);
    await fireEvent.click(view.getByText(/Provider results and failures/));
    const best = within(view.getByRole("article", { name: "velora" }));
    expect(best.getByRole("heading", { name: "velora" })).toBeVisible();
    expect(best.getByRole("img", { name: "Best quoted price" })).toHaveTextContent("⭐");
    expect(best.queryByText("Best quoted price")).toBeNull();
    expect(best.getByText("0.99% ($1.00) ahead of curve")).toBeVisible();
    expect(best.getByText("Requires simulation")).toBeVisible();
    expect(best.queryByText(/Simulated input value/)).toBeNull();
    expect(view.getByRole("article", { name: "curve" })).toHaveTextContent(
      "1% ($1.00) behind velora"
    );
  });

  it("uses simulated values after gas to rank verified routes and compares previews separately", async () => {
    store.mode = "exactIn";
    store.recommendation = "0x";
    store.recommendationBasis = "gas_adjusted";
    store.usdConversion = { native_price_usd: "2000", source: "defillama", updated_at: 1790461060 };
    store.gasAdjustedRate = {
      native_raw_per_token: "1000000000000000000",
      native_decimals: 18,
      token_decimals: 6,
    };
    store.quotes = [
      makeQuote({ provider: "curve", output_amount_raw: "100000000", gas_cost_native: "3" }),
      makeQuote({
        output_amount_raw: "99000000",
        gas_cost_native: "1",
        gas_cost_usd: null,
        trade_value_native: "99",
        trade_value_usd: null,
      }),
      makeQuote({
        provider: "velora",
        output_amount_raw: "110000000",
        simulation_status: "failed",
        trade_value_usd: null,
      }),
      makeQuote({
        provider: "relay",
        output_amount_raw: "109999000",
        simulation_status: "not_run",
        trade_value_usd: null,
      }),
    ];
    const view = render(QuoteResults);
    await fireEvent.click(view.getByText(/Provider results and failures/));
    const card = (provider: string) => view.getByRole("article", { name: provider });
    expect(view.getAllByRole("article")).toEqual([card("0x"), card("curve"), card("relay")]);
    expect(within(card("0x")).getByRole("img", { name: "Best simulated route" })).toBeVisible();
    expect(card("0x")).toHaveTextContent("1.03% ($2,000.00) ahead of curve");
    expect(card("0x")).toHaveTextContent("Simulated output value: 99 ETH");
    expect(card("0x")).toHaveTextContent("Estimated gas cost: 1 ETH");
    expect(card("curve")).toHaveTextContent("1.02% ($2,000.00) behind 0x");
    expect(view.queryByRole("article", { name: "velora" })).toBeNull();
    expect(card("relay")).toHaveTextContent("Only route");
  });
  it("sorts simulated exact-output costs lowest first and preserves tied order", async () => {
    store.mode = "exactOut";
    store.recommendationBasis = "raw_amount";
    store.quotes = [
      makeQuote({ mode: "exactOut", provider: "curve", input_amount_raw: "101000000" }),
      makeQuote({ mode: "exactOut", provider: "relay", input_amount_raw: "99000000" }),
      makeQuote({ mode: "exactOut", input_amount_raw: "99000000" }),
    ];
    const view = render(QuoteResults);
    await fireEvent.click(view.getByText(/Provider results and failures/));
    expect(view.getAllByRole("article")).toEqual(
      ["relay", "0x", "curve"].map((name) => view.getByRole("article", { name }))
    );
  });
});
