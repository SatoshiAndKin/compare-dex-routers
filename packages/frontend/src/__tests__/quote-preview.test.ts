import { describe, expect, it } from "vitest";
import { canQuoteWallet, mergePreview } from "../lib/quote-preview.js";
import { makeComparison, makeQuote, FROM, TO, SENDER } from "./quote-fixture.js";

describe("preview prices", () => {
  it.each([".", "1e3", "-1", "0"])(
    "keeps invalid input %s from crashing balance selection",
    (amount) => {
      expect(
        canQuoteWallet(
          {
            chainId: 1,
            from: FROM,
            to: TO,
            sender: SENDER,
            amount,
            mode: "exactIn",
            slippageBps: 50,
          },
          100000000n,
          6
        )
      ).toBe(false);
    }
  );
  it("compares native-sized quantities beyond Number precision without rounding", () => {
    const params = {
      chainId: 1,
      from: FROM,
      to: TO,
      sender: SENDER,
      amount: "9007199254740993.000000000000000001",
      mode: "exactIn" as const,
      slippageBps: 50,
    };
    const required = 9007199254740993000000000000000001n;
    expect(canQuoteWallet(params, required - 1n, 18)).toBe(false);
    expect(canQuoteWallet(params, required, 18)).toBe(true);
    expect(canQuoteWallet({ ...params, sender: undefined }, required, 18)).toBe(false);
  });
  it.each(["exactIn", "exactOut"] as const)(
    "sorts combined unverified %s prices without promoting them to a recommendation",
    (mode) => {
      const preview = makeComparison({
        mode,
        quotes: [
          makeQuote({
            provider: "curve",
            sender: null,
            execution: null,
            simulation_status: "not_run",
            input_amount_raw: "9007199254740993",
            output_amount_raw: "9007199254740993",
          }),
        ],
      });
      const wallet = makeComparison({
        mode,
        quotes: [
          makeQuote({
            provider: "0x",
            execution: null,
            simulation_status: "failed",
            input_amount_raw: "9007199254740994",
            output_amount_raw: "9007199254740994",
          }),
        ],
      });
      const result = mergePreview(preview, {
        ...wallet,
        recommendation: null,
        recommendation_basis: "none",
        recommendation_reason: "No verified route.",
      });
      expect(result.recommendation).toBeNull();
      expect(result.recommendation_basis).toBe("none");
      expect(result.recommendation_reason).toBe("No verified route.");
    }
  );
  it("does not bring back a preview after a wallet simulation fails", () => {
    const wallet = makeComparison({
      quotes: [],
      failures: [
        {
          provider: "0x",
          stage: "simulation",
          error: {
            name: "Error",
            message: "Swap reverted",
            code: null,
            cause: null,
            details: null,
          },
        },
      ],
      recommendation: null,
      recommendation_basis: "none",
    });
    const result = mergePreview(makeComparison(), wallet);
    expect(result.quotes.map((quote) => quote.provider)).toEqual(["curve"]);
    expect(result.failures).toEqual(wallet.failures);
  });
});

it("keeps server ordering for verified routes and raw ordering for all retained prices", () => {
  const wallet = makeComparison({
    mode: "exactOut",
    recommendation: "curve",
    quotes: [
      makeQuote({ provider: "curve", input_amount_raw: "30" }),
      makeQuote({ provider: "0x", input_amount_raw: "20" }),
      makeQuote({
        provider: "relay",
        simulation_status: "failed",
        execution: null,
        input_amount_raw: "10",
      }),
    ],
  });
  const preview = makeComparison({
    mode: "exactOut",
    quotes: [
      makeQuote({
        provider: "kyberswap",
        sender: null,
        execution: null,
        simulation_status: "not_run",
        input_amount_raw: "1",
      }),
    ],
  });
  const result = mergePreview(preview, wallet);
  expect(result.quotes.map((quote) => quote.provider)).toEqual([
    "curve",
    "0x",
    "kyberswap",
    "relay",
  ]);
  expect(result.recommendation).toBe("curve");
  expect(result.recommendation_basis).toBe("gas_adjusted");
});
