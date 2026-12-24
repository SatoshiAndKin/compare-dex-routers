import { formatUnits } from "viem";

/** Full-trade ratio, rounded to six significant digits without floating-point arithmetic. */
export function formatQuoteRate(received: string, paid: string): string | null {
  const decimal = /^(\d+)(?:\.(\d+))?$/;
  const output = decimal.exec(received);
  const input = decimal.exec(paid);
  if (!output || !input) return null;
  const outputFraction = output[2] ?? "";
  const inputFraction = input[2] ?? "";
  const numerator = BigInt(`${output[1]}${outputFraction}`) * 10n ** BigInt(inputFraction.length);
  const denominator = BigInt(`${input[1]}${inputFraction}`) * 10n ** BigInt(outputFraction.length);
  if (numerator === 0n || denominator === 0n) return null;

  let exponent = numerator.toString().length - denominator.toString().length;
  const belowPower =
    exponent >= 0
      ? numerator < denominator * 10n ** BigInt(exponent)
      : numerator * 10n ** BigInt(-exponent) < denominator;
  if (belowPower) exponent -= 1;
  const places = 5 - exponent;
  const scaledNumerator = numerator * 10n ** BigInt(Math.max(0, places));
  const scaledDenominator = denominator * 10n ** BigInt(Math.max(0, -places));
  const rounded = (scaledNumerator * 2n + scaledDenominator) / (scaledDenominator * 2n);
  return places >= 0 ? formatUnits(rounded, places) : (rounded * 10n ** BigInt(-places)).toString();
}

export function formatQuoteRates(
  input: string,
  inputSymbol: string,
  output: string,
  outputSymbol: string
): [string, string] | null {
  const forward = formatQuoteRate(output, input);
  const reverse = formatQuoteRate(input, output);
  return forward && reverse
    ? [
        `1 ${inputSymbol} = ${forward} ${outputSymbol}`,
        `1 ${outputSymbol} = ${reverse} ${inputSymbol}`,
      ]
    : null;
}

/** Compare against a nonzero baseline, without rounding token amounts first. */
export function formatPriceDifference(amount: bigint, baseline: bigint): string {
  const deviation = amount > baseline ? amount - baseline : baseline - amount;
  const divisor = baseline < 0n ? -baseline : baseline;
  if (deviation === 0n) return "0%";
  const scaled = deviation * 10_000n;
  if (scaled < divisor) return "<0.01%";
  const basisPoints = (scaled + divisor / 2n) / divisor;
  return `${formatUnits(basisPoints, 2)}%`;
}
