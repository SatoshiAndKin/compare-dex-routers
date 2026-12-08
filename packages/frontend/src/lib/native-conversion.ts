import { encodeFunctionData, isAddress, maxUint256, parseUnits } from "viem";
import type { NativeAsset } from "./stores/configStore.svelte.js";
import { isNativeToken, NATIVE_TOKEN } from "./native.js";
import { gasMargin, hex, quantity, type WalletTransaction } from "./wallet-rpc.js";
import type { EIP1193Provider } from "./stores/walletStore.svelte.js";

const wrapperAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

export function nativeConversion(asset: NativeAsset | undefined, from?: string, to?: string) {
  if (!asset || !from || !to || !isAddress(asset.wrapped) || isNativeToken(asset.wrapped))
    return null;
  const wrapped = asset.wrapped.toLowerCase();
  if (isNativeToken(from) && to.toLowerCase() === wrapped) return { asset, unwrap: false };
  if (from.toLowerCase() === wrapped && isNativeToken(to)) return { asset, unwrap: true };
  return null;
}

export type NativeConversion = NonNullable<ReturnType<typeof nativeConversion>>;

export function conversionAmount(text: string, decimals: number): bigint | null {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const fraction = text.split(".")[1]?.replace(/0+$/, "") ?? "";
  if (fraction.length > decimals) return null;
  const raw = parseUnits(text, decimals);
  return raw > 0n && raw <= maxUint256 ? raw : null;
}

export function conversionTransaction(
  { asset, unwrap }: NativeConversion,
  account: string,
  amount: bigint
): WalletTransaction {
  return {
    from: account,
    chainId: hex(asset.chainId),
    to: asset.wrapped,
    value: unwrap ? "0x0" : hex(amount),
    data: unwrap
      ? encodeFunctionData({ abi: wrapperAbi, functionName: "withdraw", args: [amount] })
      : encodeFunctionData({ abi: wrapperAbi, functionName: "deposit" }),
  };
}

export async function estimateConversionGas(
  provider: EIP1193Provider,
  tx: WalletTransaction
): Promise<bigint> {
  const code = await provider.request({ method: "eth_getCode", params: [tx.to, "latest"] });
  if (typeof code !== "string" || !/^0x(?:[0-9a-f]{2})+$/i.test(code))
    throw new Error("Wrapped token contract is unavailable on this network.");
  const gas = quantity(
    await provider.request({ method: "eth_estimateGas", params: [tx] }),
    "Conversion gas estimate"
  );
  if (gas <= 0n) throw new Error("Conversion gas estimate is unavailable.");
  return gasMargin(gas);
}

export const conversionInputToken = ({ asset, unwrap }: NativeConversion) =>
  unwrap ? asset.wrapped : NATIVE_TOKEN;
