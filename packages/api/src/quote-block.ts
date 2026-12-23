import type { PublicClient } from "viem";
import type { QuoteResult } from "./quote-response.js";

const BLOCK_LOOKUP_TIMEOUT_MS = 1_500;

async function readBlock(client: PublicClient, number?: bigint) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const block = await Promise.race([
      client.getBlock(number === undefined ? { blockTag: "latest" } : { blockNumber: number }),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), BLOCK_LOOKUP_TIMEOUT_MS);
      }),
    ]);
    if (
      typeof block?.number !== "bigint" ||
      (number !== undefined && block.number !== number) ||
      typeof block.timestamp !== "bigint"
    )
      return null;

    const timestamp = Number(block.timestamp);
    return Number.isSafeInteger(timestamp) && timestamp >= 0
      ? {
          number: block.number,
          timestamp,
          hash: block.hash,
          miner: block.miner,
          baseFeePerGas: block.baseFeePerGas,
        }
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function lookupQuoteBlocks(client: PublicClient) {
  const reference = readBlock(client);
  const byNumber = new Map<bigint, ReturnType<typeof readBlock>>();

  async function quoteBlock(number?: bigint): Promise<QuoteResult["quote_block"]> {
    const head = await reference;
    let block = head;
    if (number !== undefined && number !== head?.number) {
      let pending = byNumber.get(number);
      if (!pending) {
        pending = readBlock(client, number);
        byNumber.set(number, pending);
      }
      block = await pending;
    }

    return block
      ? {
          number: block.number.toString(),
          timestamp: block.timestamp,
          source: number === undefined ? "reference" : "provider",
        }
      : undefined;
  }

  return { reference, quoteBlock };
}
