import { describe, expect, it } from "vitest";
import { canQuoteWallet } from "../lib/quote-preview.js";
import { FROM, TO, SENDER } from "./quote-fixture.js";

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
});
