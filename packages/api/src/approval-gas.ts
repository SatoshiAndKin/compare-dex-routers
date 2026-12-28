import { isNativeToken } from "@spandex/core";
import {
  encodeFunctionData,
  erc20Abi,
  maxUint256,
  parseEther,
  type Address,
  type PublicClient,
} from "viem";
import { logger } from "./logger.js";

/** Request-local estimates: never reuse allowances across wallets or refreshes. */
export function createApprovalGasEstimator(
  client: PublicClient,
  inputToken: Address,
  account: Address
) {
  let block: Promise<bigint> | undefined;
  const allowances = new Map<string, Promise<bigint>>();
  const estimates = new Map<string, Promise<bigint>>();
  return async (
    quote: {
      provider: string;
      inputAmount: bigint;
      approval?: { token: Address; spender: Address } | null;
    },
    cap?: bigint
  ): Promise<bigint | null> => {
    if (isNativeToken(inputToken)) return 0n;
    // Wallet plans use the spend cap. Standard routes use an unlimited approval.
    // A synthetic simulation approval is not evidence that the wallet needs one.
    const approval = quote.approval;
    if (!approval || approval.token.toLowerCase() !== inputToken.toLowerCase()) return null;
    try {
      block ??= client.getBlockNumber({ cacheTime: 0 });
      const blockNumber = await block;
      const key = `${approval.token.toLowerCase()}:${approval.spender.toLowerCase()}`;
      let allowance = allowances.get(key);
      if (!allowance) {
        allowance = client.readContract({
          address: approval.token,
          abi: erc20Abi,
          functionName: "allowance",
          args: [account, approval.spender],
          blockNumber,
        });
        allowances.set(key, allowance);
      }
      if ((await allowance) >= (cap ?? quote.inputAmount)) return 0n;
      const amount = cap ?? maxUint256;
      const estimateKey = `${key}:${amount}`;
      let estimate = estimates.get(estimateKey);
      if (!estimate) {
        estimate = client.estimateGas({
          account,
          to: approval.token,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [approval.spender, amount],
          }),
          value: 0n,
          blockNumber,
          // Price previews work without native funds; preserve allowance and code.
          stateOverride: [{ address: account, balance: parseEther("10000") }],
        });
        estimates.set(estimateKey, estimate);
      }
      const gas = await estimate;
      return gas > 0n ? gas : null;
    } catch (error) {
      // In particular, a zero-first token may reject the wallet's direct approval.
      // Do not advertise a free approval or a comparable total in that case.
      logger.debug({ error, provider: quote.provider }, "Required approval gas unavailable");
      return null;
    }
  };
}
