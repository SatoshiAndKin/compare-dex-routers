import { render, fireEvent } from "@testing-library/svelte";
import { describe, it, expect, beforeEach } from "vitest";
import AmountFields from "../lib/components/AmountFields.svelte";
import { formStore } from "../lib/stores/formStore.svelte.js";
import { comparisonStore } from "../lib/stores/comparisonStore.svelte.js";
import { makeQuote, FROM, TO } from "./quote-fixture.js";
import { tick } from "svelte";

describe("AmountFields", () => {
  beforeEach(() => {
    comparisonStore.invalidate();
    // Reset form state
    formStore.mode = "exactIn";
    formStore.sellAmount = "";
    formStore.receiveAmount = "";
    formStore.fromToken = null;
    formStore.toToken = null;
  });

  it.each(["exactIn", "exactOut"] as const)(
    "carries the selected %s quote into the other mode without losing precision",
    async (mode) => {
      formStore.mode = mode;
      formStore.fromToken = { address: FROM, symbol: "USDC", decimals: 18 };
      formStore.toToken = { address: TO, symbol: "USDT", decimals: 18 };
      formStore.sellAmount = "4161.636507410085088097";
      formStore.receiveAmount = "1454.297535508463832644";
      const quote = makeQuote({
        mode,
        amount: mode === "exactIn" ? formStore.sellAmount : formStore.receiveAmount,
        input_amount: formStore.sellAmount,
        output_amount: formStore.receiveAmount,
      });
      comparisonStore.quotes = [quote];
      comparisonStore.recommendation = "0x";
      const view = render(AmountFields);
      const exact = view.getByRole("spinbutton");
      expect(exact).toHaveValue(Number(quote.amount));
      expect((exact as HTMLInputElement).value).toBe(quote.amount);
      expect(view.getAllByRole("spinbutton")).toHaveLength(1);
      comparisonStore.isLoading = true;
      comparisonStore.isStale = true;
      await tick();
      expect((exact as HTMLInputElement).value).toBe(quote.amount);
      comparisonStore.isLoading = false;
      comparisonStore.isStale = false;
      comparisonStore.quotes = [
        makeQuote({
          ...quote,
          input_amount: "4000.000000000000000001",
          output_amount: "1400.000000000000000002",
        }),
      ];
      await tick();
      const otherMode = mode === "exactIn" ? "Exact Output" : "Exact Input";
      await fireEvent.click(view.getByRole("button", { name: otherMode }));
      expect(mode === "exactIn" ? formStore.receiveAmount : formStore.sellAmount).toBe(
        mode === "exactIn" ? "1400.000000000000000002" : "4000.000000000000000001"
      );
    }
  );

  it("does not carry an old quote into another token pair", async () => {
    formStore.fromToken = { address: TO, symbol: "USDT", decimals: 6 };
    formStore.toToken = { address: FROM, symbol: "USDC", decimals: 6 };
    comparisonStore.quotes = [makeQuote()];
    comparisonStore.recommendation = "0x";
    const view = render(AmountFields);
    await fireEvent.click(view.getByRole("button", { name: "Exact Output" }));
    expect(view.getByLabelText("YOU RECEIVE USDC")).toHaveValue(null);
  });

  it.each(["exactIn", "exactOut"] as const)("shows no quote for a zero %s price", async (mode) => {
    formStore.mode = mode;
    formStore.fromToken = { address: FROM, symbol: "USDC", decimals: 6 };
    formStore.toToken = { address: TO, symbol: "USDT", decimals: 6 };
    if (mode === "exactIn") formStore.sellAmount = "100";
    else formStore.receiveAmount = "100";
    comparisonStore.isLoading = true;
    const view = render(AmountFields);
    comparisonStore.quotes = [
      makeQuote({
        mode,
        ...(mode === "exactIn"
          ? { output_amount: "0", output_amount_raw: "0" }
          : { input_amount: "0", input_amount_raw: "0" }),
      }),
    ];
    comparisonStore.recommendation = "0x";
    comparisonStore.isLoading = false;
    await tick();
    await fireEvent.click(
      view.getByRole("button", { name: mode === "exactIn" ? "Exact Output" : "Exact Input" })
    );
    expect(view.getByRole("spinbutton")).toHaveValue(null);
  });

  it.each(["exactIn", "exactOut"] as const)("renders only the editable %s field", (mode) => {
    formStore.mode = mode;
    const view = render(AmountFields);
    expect(view.getByRole("spinbutton")).toHaveAccessibleName(
      mode === "exactIn" ? "YOU SELL" : "YOU RECEIVE"
    );
    expect(view.getAllByRole("spinbutton")).toHaveLength(1);
  });

  it("Exact Output button switches from exactIn to exactOut", async () => {
    const { getByRole } = render(AmountFields);

    expect(formStore.mode).toBe("exactIn");

    const exactOutBtn = getByRole("button", { name: /exact output/i });
    await fireEvent.click(exactOutBtn);

    expect(formStore.mode).toBe("exactOut");
  });

  it("Exact Input button switches from exactOut back to exactIn", async () => {
    formStore.mode = "exactOut";

    const { getByRole } = render(AmountFields);

    const exactInBtn = getByRole("button", { name: /exact input/i });
    await fireEvent.click(exactInBtn);

    expect(formStore.mode).toBe("exactIn");
  });

  it("typing in sell input updates formStore.sellAmount", async () => {
    const { getByLabelText } = render(AmountFields);

    const sellInput = getByLabelText("YOU SELL");
    await fireEvent.input(sellInput, { target: { value: "1.5" } });

    expect(formStore.sellAmount).toBe("1.5");
  });

  it("typing in receive input updates formStore.receiveAmount and mode", async () => {
    const { getByLabelText } = render(AmountFields);

    formStore.mode = "exactOut";
    await tick();
    const receiveInput = getByLabelText("YOU RECEIVE");
    await fireEvent.input(receiveInput, { target: { value: "100" } });

    expect(formStore.receiveAmount).toBe("100");
    expect(formStore.mode).toBe("exactOut");
  });

  it("shows token symbol in labels when tokens are selected", async () => {
    formStore.fromToken = {
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      symbol: "USDC",
      decimals: 6,
    };
    formStore.toToken = {
      address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      symbol: "USDT",
      decimals: 6,
    };

    const { getByLabelText } = render(AmountFields);

    expect(getByLabelText("YOU SELL USDC")).toBeTruthy();
    formStore.mode = "exactOut";
    await tick();
    expect(getByLabelText("YOU RECEIVE USDT")).toBeTruthy();
  });

  it("Exact Output button is active when in exactOut mode", () => {
    formStore.mode = "exactOut";

    const { getByRole } = render(AmountFields);

    const exactOutBtn = getByRole("button", { name: /exact output/i });
    expect(exactOutBtn.classList.contains("active")).toBe(true);
  });
});
