import { makeQuote } from "./quote-fixture.js";
import { render, fireEvent } from "@testing-library/svelte";
import { describe, it, expect, beforeEach, vi } from "vitest";
import SwapConfirmationModal from "../lib/components/SwapConfirmationModal.svelte";
import { transactionStore } from "../lib/stores/transactionStore.svelte.js";
import { preferencesStore } from "../lib/stores/preferencesStore.svelte.js";

// ---------------------------------------------------------------------------
// Mock data
// ---------------------------------------------------------------------------

const mockSpandexQuote = makeQuote();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resetTransactionStore(): void {
  // Cancel any pending confirmation
  transactionStore.cancelSwap();
  transactionStore.allowances = {};
  transactionStore.swapStatus = {};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("SwapConfirmationModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetTransactionStore();
  });

  // ---------------------------------------------------------------------------
  // Hidden when no confirmation pending
  // ---------------------------------------------------------------------------

  it("renders nothing when swapConfirmation is null", () => {
    const { container } = render(SwapConfirmationModal);
    expect(container.querySelector(".modal-backdrop")).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // Shown when confirmation pending
  // ---------------------------------------------------------------------------

  it("shows modal when swapConfirmation is set", () => {
    // Set confirmation state directly
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { container } = render(SwapConfirmationModal);
    expect(container.querySelector(".modal-backdrop")).not.toBeNull();
  });

  it('renders "Confirm Swap" title when open', () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByRole } = render(SwapConfirmationModal);
    expect(getByRole("heading", { name: "Confirm Swap" })).toBeTruthy();
  });

  // ---------------------------------------------------------------------------
  // Trade details
  // ---------------------------------------------------------------------------

  it("displays input amount and symbol", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    expect(getByText("100")).toBeTruthy();
    expect(getByText("USDC")).toBeTruthy();
  });

  it("displays output amount and symbol", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    expect(getByText(/99\.95/)).toBeTruthy();
    expect(getByText("USDT")).toBeTruthy();
  });

  it("displays gas cost when available", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    expect(getByText(/0\.0024 ETH/)).toBeTruthy();
  });

  it("shows router address in full (never truncated)", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    // Full 42-char address must appear in the DOM
    expect(getByText("0xdef1c0ded9bec7f1a1670819833240f027b25eff")).toBeTruthy();
  });

  it("shows token addresses in full (never truncated)", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    // From token address — full 42 chars
    expect(getByText("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")).toBeTruthy();
  });

  it('shows router name "spandex"', () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getAllByText } = render(SwapConfirmationModal);
    const els = getAllByText(/spandex/i);
    expect(els.length).toBeGreaterThan(0);
  });

  it("has a dialog role for accessibility", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByRole } = render(SwapConfirmationModal);
    expect(getByRole("dialog")).toBeTruthy();
  });

  // ---------------------------------------------------------------------------
  // Cancel dismisses modal
  // ---------------------------------------------------------------------------

  it("Cancel button calls cancelSwap", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const cancelSpy = vi.spyOn(transactionStore, "cancelSwap");
    const { getByText } = render(SwapConfirmationModal);

    fireEvent.click(getByText("Cancel"));

    expect(cancelSpy).toHaveBeenCalledOnce();
  });

  it("Cancel clears swapConfirmation", async () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    fireEvent.click(getByText("Cancel"));

    expect(transactionStore.swapConfirmation).toBeNull();
  });

  it("close button (×) cancels", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const cancelSpy = vi.spyOn(transactionStore, "cancelSwap");
    const { getByLabelText } = render(SwapConfirmationModal);
    cancelSpy.mockClear();

    fireEvent.click(getByLabelText("Cancel swap"));

    expect(cancelSpy).toHaveBeenCalledOnce();
  });

  it("Escape key cancels", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const cancelSpy = vi.spyOn(transactionStore, "cancelSwap");
    const { getByRole } = render(SwapConfirmationModal);
    cancelSpy.mockClear();

    fireEvent.keyDown(getByRole("dialog"), { key: "Escape" });

    expect(cancelSpy).toHaveBeenCalledOnce();
  });

  // ---------------------------------------------------------------------------
  // Confirm triggers swap
  // ---------------------------------------------------------------------------

  it('"Confirm Swap" button calls confirmSwap', () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const confirmSpy = vi.spyOn(transactionStore, "confirmSwap");
    const { getByRole } = render(SwapConfirmationModal);

    fireEvent.click(getByRole("button", { name: "Confirm Swap" }));

    expect(confirmSpy).toHaveBeenCalledOnce();
  });

  it("Confirm clears swapConfirmation", () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote,
    };

    const { getByRole } = render(SwapConfirmationModal);
    fireEvent.click(getByRole("button", { name: "Confirm Swap" }));

    expect(transactionStore.swapConfirmation).toBeNull();
  });

  it("warns when DeFiLlama cannot check the trade, regardless of the threshold", () => {
    expect(preferencesStore.setDefillamaWarningPercent("100")).toBeNull();
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: makeQuote({ defillama_price_check: null }),
    };
    const { getByRole } = render(SwapConfirmationModal);
    expect(getByRole("alert")).toHaveTextContent("DeFiLlama price check unavailable");
    expect(getByRole("dialog")).toHaveAccessibleDescription(/DeFiLlama price check unavailable/);
    expect(getByRole("button", { name: "Swap Anyway" })).toBeVisible();
  });

  it.each([
    [5, false],
    [49, false],
    [50, true],
    [51, true],
  ])("warns for a %i bps DeFiLlama shortfall only at or above the threshold", (bps, warns) => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: {
        ...mockSpandexQuote,
        defillama_price_check: {
          worse_than_reference: true,
          shortfall_bps: bps,
          shortfall_usd: "1.25",
        },
      },
    };

    const { getByRole, queryByRole } = render(SwapConfirmationModal);
    if (warns) {
      expect(getByRole("alert")).toHaveTextContent(`${(bps / 100).toFixed(2)}% ($1.25) below`);
      expect(getByRole("button", { name: "Swap Anyway" })).toBeVisible();
    } else {
      expect(queryByRole("alert")).toBeNull();
      expect(getByRole("button", { name: "Confirm Swap" })).toBeVisible();
    }
  });

  it("shows provenance and requires Swap Anyway for a route using a blocked token", () => {
    const address = "0xce3f08e664693ca792cace4af1364d5e220827b2";
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: {
        ...mockSpandexQuote,
        blocked_tokens: [
          {
            chainId: 1,
            address,
            blockSource: "Flashprofits",
            blockReason: "This SAITAMA contract migrated.",
            blockSourceUrl: "https://example.org/migration",
          },
        ],
      },
    };
    const { getByRole } = render(SwapConfirmationModal);
    expect(getByRole("alert")).toHaveTextContent(address);
    expect(getByRole("alert")).toHaveTextContent("This SAITAMA contract migrated.");
    expect(getByRole("link", { name: "Flashprofits" })).toHaveAttribute(
      "href",
      "https://example.org/migration"
    );
    expect(getByRole("button", { name: "Swap Anyway" })).toBeVisible();
  });

  it("reports a shortfall under one basis point when the threshold is zero", () => {
    expect(preferencesStore.setDefillamaWarningPercent("0")).toBeNull();
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: {
        ...mockSpandexQuote,
        defillama_price_check: {
          worse_than_reference: true,
          shortfall_bps: 0,
          shortfall_usd: "0.000001",
        },
      },
    };
    const { getByRole } = render(SwapConfirmationModal);
    expect(getByRole("alert")).toHaveTextContent("less than 0.01% (<$0.01) below");
    expect(getByRole("button", { name: "Swap Anyway" })).toBeVisible();
  });

  // ---------------------------------------------------------------------------
  // exactOut mode display
  // ---------------------------------------------------------------------------

  it("shows estimated spend and its cap in exactOut mode", () => {
    const exactOutQuote: ReturnType<typeof makeQuote> = {
      ...mockSpandexQuote,
      mode: "exactOut",
      max_input_amount: "1.01",
    };

    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: exactOutQuote,
    };

    const { getByText } = render(SwapConfirmationModal);
    expect(getByText("Estimated spend")).toBeTruthy();
    expect(getByText("Maximum spend")).toBeTruthy();
    expect(getByText("You receive (exact)")).toBeTruthy();
    expect(getByText("1.01 USDC")).toBeVisible();
    expect(getByText("Max slippage")).toBeVisible();
    expect(getByText("0.50%")).toBeVisible();
  });

  it('shows "You sell" label in exactIn mode', () => {
    transactionStore.swapConfirmation = {
      routerName: "spandex",
      quote: mockSpandexQuote, // mode: 'exactIn'
    };

    const { getByText } = render(SwapConfirmationModal);
    expect(getByText("You sell")).toBeTruthy();
  });

  it.each([
    ["100000000", "97500000", "Spend 2.5% less than original quote"],
    ["100000000", "102500000", "Spend 2.5% more than original quote"],
    ["100000000", "100001000", "Spend <0.01% more than original quote"],
    ["100000000", "100000000", "0% change from original quote"],
    ["0", "100000000", "Change from original quote unavailable"],
  ])(
    "compares refreshed exact-output spend with original amount %s",
    (original, fresh, message) => {
      transactionStore.swapConfirmation = {
        routerName: "spandex",
        quote: makeQuote({ mode: "exactOut", input_amount_raw: fresh, trade_value_usd: null }),
        originalAmountRaw: original,
      };

      const { getByRole } = render(SwapConfirmationModal);
      expect(getByRole("status")).toHaveTextContent(message);
    }
  );
});
