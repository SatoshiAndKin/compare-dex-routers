import { createClient, erc20Abi, http, type Address } from "viem";
import { getBalance, readContract } from "viem/actions";
import { arbitrum, avalanche, base, bsc, mainnet, optimism, polygon } from "viem/chains";
import { isNativeToken } from "./native.js";

const chains = [mainnet, base, arbitrum, optimism, polygon, bsc, avalanche];

export function watchBalanceReader(chainId: number, account: Address, signal: AbortSignal) {
  const chain = chains.find((entry) => entry.id === chainId);
  if (!chain) return null;

  const client = createClient({
    chain,
    transport: http(undefined, {
      retryCount: 0,
      timeout: 5_000,
      fetchOptions: { referrerPolicy: "no-referrer", signal },
    }),
  });

  return (token: string) =>
    isNativeToken(token)
      ? getBalance(client, { address: account })
      : readContract(client, {
          abi: erc20Abi,
          address: token as Address,
          functionName: "balanceOf",
          args: [account],
        });
}
