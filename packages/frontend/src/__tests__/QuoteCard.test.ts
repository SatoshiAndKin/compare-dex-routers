import { render, within } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import QuoteCard from "../lib/components/QuoteCard.svelte";
import { makeQuote } from "./quote-fixture.js";

describe("QuoteCard", () => {
  it("keeps the best price in the heading and omits the duplicate selected router", () => {
    const quote = makeQuote({ provider: "curve" });
    const view = render(QuoteCard, { props: { quote } });
    const card = view.getByRole("group", { name: "Quote from curve" });
    expect(card).not.toHaveTextContent("curve");
    expect(card).not.toHaveTextContent(quote.output_amount);
    expect(within(card).queryByRole("button", { name: "Execute swap" })).toBeNull();
  });

  it.each(["exactIn", "exactOut"] as const)(
    "identifies the selected %s price when it differs",
    (mode) => {
      const quote = makeQuote({
        mode,
        provider: "curve",
        simulation_status: "not_run",
        execution: null,
      });
      const view = render(QuoteCard, { props: { quote, showSelected: true } });
      const card = view.getByRole("group", { name: "Quote from curve" });
      expect(card).toHaveTextContent("Selected curve");
      expect(card).toHaveTextContent(mode === "exactIn" ? "99.95 USDT" : "100 USDC");
      expect(card).toHaveTextContent("Quote only");
    }
  );
});
