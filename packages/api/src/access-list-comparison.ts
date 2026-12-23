import {
  numberToHex,
  zeroAddress,
  type AccessList,
  type Address,
  type EIP1193Parameters,
  type EIP1193RequestOptions,
  type Hex,
  type PublicClient,
  type PublicRpcSchema,
  type RpcAccountStateOverride,
  type RpcStateOverride,
} from "viem";
import { simulateBlocks } from "viem/actions";
import type { lookupQuoteBlocks } from "./quote-block.js";
import type { QuoteResult } from "./quote-response.js";

type Simulation = Extract<PublicRpcSchema[number], { Method: "eth_simulateV1" }>;
type SimulationRequest = Simulation["Parameters"][0];
type SimulatedBlock = Simulation["ReturnType"][number];
type Call = NonNullable<SimulationRequest["blockStateCalls"][number]["calls"]>[number];
type Capture = { request: SimulationRequest; block: SimulatedBlock; index: number };
type Transaction = { from: Address; to: Address; data: Hex; value?: bigint };
type Comparison = NonNullable<QuoteResult["access_list_comparison"]>;
type VerifiedList = NonNullable<NonNullable<QuoteResult["execution"]>["access_list"]>;
export type AccessListResult = { comparison: Comparison; selected?: VerifiedList };
type Candidate = { gas: bigint; list: AccessList; gasLimit: bigint };
type TraceAccount = Omit<RpcAccountStateOverride, "nonce"> & {
  nonce?: number | Hex;
  storage?: RpcAccountStateOverride["stateDiff"];
};
type TraceState = Record<Address, TraceAccount>;

const NATIVE_BALANCE_SELECTOR = "0x4d2301cc";
const ZERO_SLOT = `0x${"0".repeat(64)}` as Hex;
const TIMEOUT_MS = 3_000;

export type AccessListComparisonOptions = {
  rpcUrl: string;
  signal?: AbortSignal;
  reference?: ReturnType<typeof lookupQuoteBlocks>["reference"];
};

export function captureSwapSimulation(
  client: PublicClient,
  transaction: Transaction,
  options: AccessListComparisonOptions
): {
  client: PublicClient;
  compare: (gasUsed: bigint | undefined) => Promise<AccessListResult | null>;
} {
  let capture: Capture | undefined;
  // The wrapper observes the typed RPC response and forwards it unchanged.
  const request = (async (
    args: EIP1193Parameters<PublicRpcSchema>,
    requestOptions?: EIP1193RequestOptions
  ) => {
    const result = await client.request(args, requestOptions);
    if (args.method === "eth_simulateV1") {
      const [request] = args.params as Simulation["Parameters"];
      const [block] = result as Simulation["ReturnType"];
      const calls = request.blockStateCalls[0]?.calls;
      if (block && calls && request.blockStateCalls.length === 1) {
        const matches = calls.flatMap((call, index) =>
          call.from?.toLowerCase() === transaction.from.toLowerCase() &&
          call.to?.toLowerCase() === transaction.to.toLowerCase() &&
          call.data?.toLowerCase() === transaction.data.toLowerCase() &&
          BigInt(call.value ?? 0) === (transaction.value ?? 0n)
            ? [index]
            : []
        );
        const [index] = matches;
        if (index !== undefined && matches.length === 1 && block.calls[index]?.status === "0x1")
          capture = { request, block, index };
      }
    }
    return result;
  }) as PublicClient["request"];
  const wrapped: PublicClient = {
    ...client,
    request,
    simulateBlocks: (parameters) => simulateBlocks(wrapped, parameters),
  };
  return {
    client: wrapped,
    compare: async (gasUsed: bigint | undefined): Promise<AccessListResult | null> => {
      if (!capture || !gasUsed) return null;
      try {
        const measured = capture.block.calls[capture.index]?.gasUsed;
        return measured && BigInt(measured) === gasUsed
          ? await compareAccessLists(capture, options)
          : null;
      } catch {
        // Providers without tracing or historical state can still return the original wallet quote.
        return null;
      }
    },
  };
}

function applyStateChanges(state: RpcStateOverride, pre: TraceState, post: TraceState) {
  for (const [address, account] of Object.entries(post) as Array<[Address, TraceAccount]>) {
    const override = (state[address.toLowerCase() as Address] ??= {});
    if (account.balance !== undefined) override.balance = account.balance;
    if (account.code !== undefined) override.code = account.code;
    if (account.nonce !== undefined) override.nonce = numberToHex(BigInt(account.nonce));
    for (const [slot, value] of Object.entries(account.storage ?? {}))
      (override.state ?? (override.stateDiff ??= {}))[slot as Hex] = value;
  }
  for (const [address, account] of Object.entries(pre) as Array<[Address, TraceAccount]>) {
    const next = post[address];
    if (!next) throw new Error("Prefix removed an account");
    const override = (state[address.toLowerCase() as Address] ??= {});
    for (const slot of Object.keys(account.storage ?? {}) as Hex[]) {
      if (next.storage?.[slot] === undefined)
        (override.state ?? (override.stateDiff ??= {}))[slot] = ZERO_SLOT;
    }
  }
}

function sameBlock(left: SimulatedBlock, right: SimulatedBlock) {
  return (
    left.number === right.number &&
    left.parentHash === right.parentHash &&
    left.timestamp === right.timestamp &&
    left.miner === right.miner &&
    left.baseFeePerGas === right.baseFeePerGas &&
    left.calls.length === right.calls.length
  );
}

function sameLogs(left: SimulatedBlock["calls"][number], right: SimulatedBlock["calls"][number]) {
  const effects = (result: typeof left) =>
    (result.logs ?? []).map(({ address, topics, data }) => [address, topics, data]);
  return JSON.stringify(effects(left)) === JSON.stringify(effects(right));
}

function sameSettlement(
  baseline: SimulatedBlock,
  variant: SimulatedBlock,
  calls: readonly Call[],
  index: number
) {
  const swap = calls[index];
  const gasWithout = baseline.calls[index]?.gasUsed;
  const gasWith = variant.calls[index]?.gasUsed;
  if (!swap || !gasWithout || !gasWith || !sameBlock(baseline, variant)) return false;
  const gasSaved = BigInt(gasWithout) - BigInt(gasWith);
  return baseline.calls.every((before, i) => {
    const after = variant.calls[i];
    if (
      !after ||
      before.status !== "0x1" ||
      after.status !== before.status ||
      !sameLogs(before, after)
    )
      return false;
    // Some routers return internal gas measurements in the swap return data.
    // Transfer logs and the surrounding balance probes measure settlement.
    if (i === index) return true;
    if (before.gasUsed !== after.gasUsed) return false;
    const data = calls[i]?.data?.toLowerCase();
    if (
      i > index &&
      data?.startsWith(NATIVE_BALANCE_SELECTOR) &&
      data.slice(10) === swap.from?.slice(2).toLowerCase().padStart(64, "0")
    )
      return (
        BigInt(after.returnData) - BigInt(before.returnData) ===
        gasSaved * BigInt(swap.gasPrice ?? 0)
      );
    return before.returnData === after.returnData;
  });
}

function discoveryContext(
  swap: Call,
  block: SimulatedBlock,
  head: Awaited<AccessListComparisonOptions["reference"]>
) {
  // Discovery runs on the parent, which can have a different fee recipient
  // and a higher base fee. Reuse the quote lookup only on an exact hash match.
  const discoveryBlock = head?.hash === block.parentHash ? head : undefined;
  const baseFee = discoveryBlock?.baseFeePerGas;
  const discovery =
    swap.gasPrice && baseFee != null && baseFee > BigInt(swap.gasPrice)
      ? { ...swap, gasPrice: numberToHex(baseFee) }
      : swap;
  const warmed = new Set(
    [swap.from, swap.to, block.miner, discoveryBlock?.miner].map((address) =>
      address?.toLowerCase()
    )
  );
  return { discovery, warmed };
}

async function compareAccessLists(
  { request, block, index }: Capture,
  options: AccessListComparisonOptions
): Promise<AccessListResult | null> {
  if (!block.parentHash || block.number === null || BigInt(block.number) === 0n) return null;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    const response = await fetch(options.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal,
    });
    const body: { result?: T } = await response.json();
    if (!response.ok || body.result == null) throw new Error("Access list RPC failed");
    return body.result;
  }

  const envelope = request.blockStateCalls[0];
  const calls = envelope?.calls;
  const swap = calls?.[index];
  if (!calls || !swap?.from || !swap.to || !swap.gasPrice || swap.accessList?.length) return null;
  const parent = numberToHex(BigInt(block.number) - 1n);
  const pinned = { blockHash: block.parentHash, requireCanonical: true };
  const state: RpcStateOverride = Object.fromEntries(
    Object.entries(structuredClone(envelope.stateOverrides ?? {})).map(([address, account]) => [
      address.toLowerCase(),
      account,
    ])
  );
  const blockOverrides = {
    number: block.number,
    time: block.timestamp,
    baseFeePerGas: block.baseFeePerGas,
    gasLimit: block.gasLimit,
    feeRecipient: block.miner,
    prevRandao: block.mixHash,
    ...envelope.blockOverrides,
  };
  const replay = async (accessList?: AccessList, gasLimit?: bigint) => {
    const replayCalls = calls.map((call, i) =>
      i === index && accessList
        ? { ...swap, type: "0x1", accessList, ...(gasLimit && { gas: numberToHex(gasLimit) }) }
        : call
    );
    const [result] = await rpc<Simulation["ReturnType"]>("eth_simulateV1", [
      { ...request, traceTransfers: true, blockStateCalls: [{ ...envelope, calls: replayCalls }] },
      parent,
    ]);
    if (!result || !sameBlock(block, result)) throw new Error("Simulation block changed");
    return result;
  };

  const baseline = await replay();
  const baselineGas = baseline.calls[index]?.gasUsed;
  if (
    !baselineGas ||
    baseline.calls.some((call, i) => {
      const original = block.calls[i];
      return (
        call.status !== "0x1" ||
        call.status !== original?.status ||
        call.gasUsed !== original.gasUsed ||
        call.returnData !== original.returnData
      );
    })
  )
    return null;
  const gasWithout = BigInt(baselineGas);

  for (const call of calls.slice(0, index)) {
    // These balance and allowance probes do not change the simulated swap state.
    const selector = call.data?.slice(0, 10);
    if (selector === NATIVE_BALANCE_SELECTOR || call.from === zeroAddress) continue;
    const diff = await rpc<{ pre: TraceState; post: TraceState }>("debug_traceCall", [
      call,
      pinned,
      {
        tracer: "prestateTracer",
        tracerConfig: { diffMode: true },
        stateOverrides: state,
        blockOverrides,
      },
    ]);
    applyStateChanges(state, diff.pre, diff.post);
  }

  const { discovery, warmed } = discoveryContext(swap, block, await options.reference);
  const created = await rpc<{ accessList: AccessList; error?: string }>("eth_createAccessList", [
    discovery,
    pinned,
    state,
  ]);
  if (created.error || !created.accessList.length) return null;
  // Even 12 first-touch writes only break even at 200 gas saved per key and 2,400 per address.
  const trimmed = created.accessList.filter(
    ({ address, storageKeys }) => !warmed.has(address.toLowerCase()) || storageKeys.length > 12
  );

  const measure = async (list: AccessList): Promise<Candidate | undefined> => {
    if (!list.length) return;
    try {
      const result = await replay(list);
      const receipt = result.calls[index];
      if (!receipt?.gasUsed || !sameSettlement(baseline, result, calls, index)) return;
      const gas = BigInt(receipt.gasUsed);
      if (gas <= 0n) return;
      const gasLimit = swap.gas ? BigInt(swap.gas) : (gas * 6n + 4n) / 5n;
      if (swap.gas || gas >= gasWithout) return { gas, list, gasLimit };

      // A route can need more gas before refunds or inside a nested call.
      const beforeRefund = BigInt(receipt.maxUsedGas ?? receipt.gasUsed);
      const refundMargin = (beforeRefund * 6n + 4n) / 5n;
      const limits = [...new Set([gasLimit, refundMargin, gas * 2n])]
        .filter((limit) => limit >= gasLimit)
        .sort((left, right) => (left < right ? -1 : 1));
      for (const limit of limits) {
        const limited = await replay(list, limit);
        const measured = limited.calls[index]?.gasUsed;
        if (measured && BigInt(measured) > 0n && sameSettlement(baseline, limited, calls, index))
          return { gas: BigInt(measured), list, gasLimit: limit };
      }
    } catch {
      // A rejected candidate does not invalidate other matched candidates.
    }
  };

  const [generated, trimmedCandidate] = await Promise.all([
    measure(created.accessList),
    trimmed.length < created.accessList.length ? measure(trimmed) : undefined,
  ]);
  let best = generated;
  let variant: Comparison["variant"] = "generated";
  if (trimmedCandidate !== undefined && (best === undefined || trimmedCandidate.gas < best.gas)) {
    best = trimmedCandidate;
    variant = "trimmed";
  }
  if (best === undefined || best.gas >= gasWithout) {
    const accountsOnly = trimmed
      .filter(({ address }) => !warmed.has(address.toLowerCase()))
      .map(({ address }) => ({ address, storageKeys: [] }));
    if (
      accountsOnly.length !== trimmed.length ||
      trimmed.some(({ storageKeys }) => storageKeys.length)
    ) {
      const candidate = await measure(accountsOnly);
      if (candidate !== undefined && (best === undefined || candidate.gas < best.gas)) {
        best = candidate;
        variant = "addresses_only";
      }
    }
  }
  if (best === undefined) return null;
  return {
    comparison: {
      block_number: BigInt(block.number).toString(),
      without_access_list_gas: gasWithout.toString(),
      with_access_list_gas: best.gas.toString(),
      generated_access_list_gas: generated?.gas.toString() ?? null,
      variant,
    },
    ...(best.gas < gasWithout && {
      selected: {
        entries: best.list.map(({ address, storageKeys }) => ({
          address,
          storageKeys: [...storageKeys],
        })),
        gas_limit: best.gasLimit.toString(),
      },
    }),
  };
}
