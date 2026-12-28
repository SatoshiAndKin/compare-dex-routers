import { isNativeToken } from "@spandex/core";
import { type Address } from "viem";
import { SUPPORTED_CHAINS } from "./config.js";

export class InvalidQuoteAmount extends Error {}

export type QuoteMode = "exactIn" | "exactOut";

export interface QuoteParams {
  chainId: number;
  from: string;
  to: string;
  amount: string;
  slippageBps: number;
  maxHops?: number;
  reserveAtoms?: boolean;
  sender?: string;
  provider?: string;
  approvalSpender?: string;
  approvalOnly?: boolean;
  mode: QuoteMode;
}

export type ParseResult = { success: true; data: QuoteParams } | { success: false; error: string };

const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

export function isValidAddress(address: string): boolean {
  return ADDRESS_REGEX.test(address);
}

export const MAX_FLASHPROFITS_QUOTE_HOPS = 8;

export function parseQuoteParams(searchParams: URLSearchParams): ParseResult {
  const chainIdStr = searchParams.get("chainId");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const amount = searchParams.get("amount");
  const slippageBpsStr = searchParams.get("slippageBps") ?? "50";
  const maxHops = searchParams.get("maxHops");
  const reserveAtoms = searchParams.get("reserveAtoms");
  if (reserveAtoms !== null && reserveAtoms !== "true" && reserveAtoms !== "false") {
    return { success: false, error: "reserveAtoms must be true or false" };
  }
  const provider = searchParams.get("provider");
  const approvalSpender = searchParams.get("approvalSpender");
  const sender = searchParams.get("sender") || undefined;
  const approvalOnly = searchParams.get("approvalOnly");
  if (approvalOnly !== null && approvalOnly !== "true" && approvalOnly !== "false")
    return { success: false, error: "approvalOnly must be true or false" };
  if (approvalOnly === "true" && !sender)
    return { success: false, error: "approvalOnly requires a sender." };
  const modeStr = searchParams.get("mode") || "exactIn";

  if (!chainIdStr) {
    return { success: false, error: "Missing required param: chainId" };
  }

  const chainId = parseInt(chainIdStr, 10);
  if (isNaN(chainId) || chainId <= 0) {
    return { success: false, error: `Invalid chainId: ${chainIdStr}` };
  }

  if (!(chainId in SUPPORTED_CHAINS)) {
    return {
      success: false,
      error: `Unsupported chainId: ${chainId}. Supported: ${Object.keys(SUPPORTED_CHAINS).join(", ")}`,
    };
  }

  if (!from || !to) {
    return { success: false, error: "Missing required params: from, to (token addresses)" };
  }

  if (!isValidAddress(from)) {
    return { success: false, error: `Invalid 'from' address: ${from}` };
  }

  if (!isValidAddress(to)) {
    return { success: false, error: `Invalid 'to' address: ${to}` };
  }

  if (!amount) {
    return { success: false, error: "Missing required param: amount" };
  }

  if (!/^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(amount) || !/[1-9]/.test(amount)) {
    return { success: false, error: `Invalid amount: ${amount}` };
  }

  const slippageBps = parseInt(slippageBpsStr, 10);
  if (isNaN(slippageBps) || slippageBps < 0 || slippageBps > 10000) {
    return { success: false, error: `Invalid slippageBps: ${slippageBpsStr} (must be 0-10000)` };
  }

  if (
    maxHops !== null &&
    (!/^[1-9]$/.test(maxHops) || Number(maxHops) > MAX_FLASHPROFITS_QUOTE_HOPS)
  ) {
    return {
      success: false,
      error: `maxHops must be an integer from 1 to ${MAX_FLASHPROFITS_QUOTE_HOPS}`,
    };
  }

  if (provider !== null && !/^[a-zA-Z0-9][a-zA-Z0-9 -]{0,63}$/.test(provider))
    return { success: false, error: "Invalid provider name." };

  if (approvalSpender !== null && !isValidAddress(approvalSpender))
    return { success: false, error: "Invalid approval spender." };

  if (sender && !isValidAddress(sender)) {
    return { success: false, error: `Invalid sender address: ${sender}` };
  }

  if (modeStr === "targetOut")
    return { success: false, error: "targetOut was retired. Use mode=exactOut." };
  if (modeStr !== "exactOut" && modeStr !== "exactIn")
    return { success: false, error: "Invalid quote mode. Use exactIn or exactOut." };
  if (modeStr === "exactOut" && !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount))
    return { success: false, error: "Exact Output requires a decimal amount." };
  const mode: QuoteMode = modeStr;

  return {
    success: true,
    data: {
      chainId,
      from: isNativeToken(from as Address) ? "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" : from,
      to: isNativeToken(to as Address) ? "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" : to,
      amount,
      slippageBps,
      maxHops: maxHops === null ? undefined : Number(maxHops),
      ...(reserveAtoms === "true" && { reserveAtoms: true }),
      sender,
      ...(provider && { provider }),
      ...(approvalOnly === "true" && { approvalOnly: true }),
      ...(approvalSpender && { approvalSpender }),
      mode,
    },
  };
}
