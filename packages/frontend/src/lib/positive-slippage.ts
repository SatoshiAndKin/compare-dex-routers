const keepsSurplus = "Keeps positive slippage";
const mayKeepSurplus = "May keep positive slippage";

const labels = new Map<string, string>([
  // https://docs.nordstern.finance/swap-route#positive-slippage
  ["nordstern", keepsSurplus],
  // Collection applies to certain trades.
  // https://blog.kyberswap.com/best-place-to-buy-meme-coins-at-the-best-rate-in-2026/
  ["kyberswap", mayKeepSurplus],
  // Augustus V6.2 captures surplus by default, with token and partner exceptions.
  // https://repo.sourcify.dev/1/0x6a000f20005980200259b80c5102003040001068
  ["velora", mayKeepSurplus],
  // https://docs.0x.org/evm/0x-swap-api/guides/monetize-your-app-using-swap
  ["0x", mayKeepSurplus],
  // Section 7.7 permits retaining surplus on API requests.
  // https://li.fi/legal/commercial-api-terms-of-use
  ["lifi", mayKeepSurplus],
]);

export function positiveSlippageLabel(provider: string): string | undefined {
  return labels.get(provider);
}

export function positiveSlippageExplanation(provider: string): string {
  return positiveSlippageLabel(provider) === keepsSurplus
    ? "If the swap executes at a better price than quoted, the router keeps the surplus."
    : "If the swap executes at a better price than quoted, the router may keep some or all of the surplus.";
}
