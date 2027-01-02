import { describe, expect, it } from "vitest";
import { formatUsd, quoteCostFields } from "../lib/quote-costs.js";
import { makeQuote } from "./quote-fixture.js";

describe("USD display", () => {
  it.each([
    ["0", "$0.00"],
    ["0.000001", "<$0.01"],
    ["-0.000001", "−<$0.01"],
    ["-1.125", "−$1.13"],
    ["999.999", "$1,000.00"],
    ["0.01", "$0.01"],
    ["9007199254740993.01", "$9,007,199,254,740,993.01"],
    [null, "USD unavailable"],
  ])("formats %s as %s", (value, expected) => {
    expect(formatUsd(value)).toBe(expected);
  });
  it.each(["exactIn", "exactOut"] as const)(
    "keeps the %s comparison row when USD becomes unavailable",
    (mode) => {
      const quote = makeQuote({ mode, net_value_usd: null, gas_cost_usd: null });
      expect(quoteCostFields(quote, "gas_adjusted", true)).toEqual([
        ["Estimated gas cost", "USD unavailable"],
        ["Required approval gas cost", "None needed"],
        [
          mode === "exactIn"
            ? "Estimated output value after gas"
            : "Estimated input cost including gas",
          "USD unavailable",
        ],
      ]);
    }
  );
  it("labels wallet setup gas separately from ranked costs", () => {
    const address = "0x1111111111111111111111111111111111111111";
    const quote = makeQuote({
      wallet_setup: {
        to: address,
        data: "0x1234",
        contract: { kind: "executor", address, code_hash: `0x${"a".repeat(64)}` },
      },
      setup_gas_used: "300000",
      setup_gas_cost_native: "0.003",
      setup_gas_cost_usd: "6",
    });
    expect(quoteCostFields(quote, "gas_adjusted", true)).toContainEqual([
      "Wallet setup gas cost (excluded from ranking)",
      "$6.00",
    ]);
    expect(
      quoteCostFields(
        {
          ...quote,
          gas_used: null,
          gas_cost_native: null,
          setup_gas_cost_usd: null,
        },
        "raw_amount",
        true
      )
    ).toContainEqual(["Next setup step gas cost", "0.003 ETH"]);
  });

  it("shows the approval estimate in native units before swap simulation", () => {
    const quote = makeQuote({
      simulation_status: "not_run",
      execution: null,
      gas_cost_native: null,
      approval_gas_used: "50000",
      approval_gas_cost_native: "0.001",
      approval_gas_cost_usd: null,
    });
    expect(quoteCostFields(quote, "none", true, true)).toEqual([
      ["Swap gas cost", "Requires simulation"],
      ["Required approval gas cost", "0.001 ETH"],
    ]);
  });

  it("omits only missing costs for a disconnected preview", () => {
    const quote = makeQuote({
      sender: null,
      simulation_status: "not_run",
      gas_cost_native: null,
      approval_gas_used: null,
      approval_gas_cost_native: null,
    });
    const costs = (connected: boolean) =>
      quoteCostFields(quote, "raw_amount", connected).map(([, value]) => value);
    expect(costs(false)).toEqual([]);
    expect(quoteCostFields({ ...quote, approval_gas_used: "0" }, "raw_amount", false)).toEqual([
      ["Required approval gas cost", "None needed"],
    ]);
    expect(costs(true)).toEqual(["Unavailable", "Unavailable"]);
  });
});
