import { afterEach, expect, it, vi } from "vitest";
import { createPublicClient, custom, numberToHex, type AccessList, type Hex } from "viem";
import { captureSwapSimulation } from "../access-list-comparison.js";

const sender = "0x1111111111111111111111111111111111111111";
const router = "0x2222222222222222222222222222222222222222";
const token = "0x3333333333333333333333333333333333333333";
const parentHash = `0x${"a".repeat(64)}` as const;
const miner = "0x4444444444444444444444444444444444444444";
const childMiner = "0x5555555555555555555555555555555555555555";
const slot = `0x${"b".repeat(64)}` as const;
const word = `0x${"0".repeat(63)}1` as const;
const approval = { from: sender, to: token, data: "0x095ea7b3" } as const;
const swap = { from: sender, to: router, data: "0xe21fd0e9", gasPrice: "0x2" } as const;
const balance = { from: sender, to: token, data: "0x70a08231" } as const;

function fixture(
  gas: bigint,
  changedBalance = false,
  minimumGasLimit = 0n,
  generated: AccessList = [{ address: token, storageKeys: [slot] }],
  referenceHash: Hex = parentHash,
  listedMiner = childMiner
) {
  const call = (gasUsed: Hex, returnData: Hex = "0x") => ({
    status: "0x1",
    gasUsed,
    returnData,
    logs: [],
  });
  const makeBlock = (listed: boolean, gasLimit?: Hex, measured = gas) => ({
    miner: listed ? listedMiner : childMiner,
    number: "0x11",
    timestamp: "0x22",
    parentHash,
    calls: [
      call("0x7530"),
      {
        ...call(listed ? numberToHex(measured) : "0x186a0", listed ? "0x02" : "0x01"),
        status: gasLimit && BigInt(gasLimit) < minimumGasLimit ? "0x0" : "0x1",
      },
      call("0x5208", listed && changedBalance ? "0x0a" : "0x0b"),
    ],
  });
  const client = createPublicClient({
    transport: custom({ request: async () => [makeBlock(false)] }),
  });
  const captured = captureSwapSimulation(client, swap, {
    rpcUrl: "https://rpc.example",
    reference: Promise.resolve({
      number: 16n,
      timestamp: 22,
      hash: referenceHash,
      miner,
      baseFeePerGas: 3n,
    }),
  });
  const discovered: unknown[] = [];
  const measured: AccessList[] = [];
  const fetch = vi.fn(async (_url, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (method === "debug_traceCall") {
      expect(params[0]).toEqual(approval);
      expect(params[1]).toEqual({ blockHash: parentHash, requireCanonical: true });
      return Response.json({
        result: { pre: {}, post: { [token]: { storage: { [slot]: word } } } },
      });
    }
    if (method === "eth_createAccessList") {
      expect(params[2]).toEqual({ [token]: { stateDiff: { [slot]: word } } });
      discovered.push(params[0]);
      return Response.json({ result: { accessList: generated } });
    }
    expect(method).toBe("eth_simulateV1");
    expect(params[1]).toBe("0x10");
    const calls = params[0].blockStateCalls[0].calls;
    expect(calls).toEqual([
      approval,
      {
        ...swap,
        ...(calls[1].accessList && {
          type: "0x1",
          accessList: calls[1].accessList,
          ...(calls[1].gas && { gas: calls[1].gas }),
        }),
      },
      balance,
    ]);
    const list = calls[1].accessList;
    if (list) measured.push(list);
    return Response.json({
      result: [makeBlock(Boolean(list), calls[1].gas, list?.length > 2 ? 104_600n : gas)],
    });
  });
  vi.stubGlobal("fetch", fetch);
  return {
    captured,
    discovered,
    measured,
    baseline: () =>
      captured.client.request({
        method: "eth_simulateV1",
        params: [{ blockStateCalls: [{ calls: [approval, swap, balance] }] }, "latest"],
      }),
  };
}

afterEach(() => vi.unstubAllGlobals());

it("compares the exact swap, using approval state and the original simulation's parent", async () => {
  const { captured, baseline } = fixture(99_000n);
  await baseline();
  expect(await captured.compare(100_000n)).toEqual({
    comparison: {
      block_number: "17",
      without_access_list_gas: "100000",
      with_access_list_gas: "99000",
      generated_access_list_gas: "99000",
      variant: "generated",
    },
    selected: { entries: [{ address: token, storageKeys: [slot] }], gas_limit: "118800" },
  });
});

it("reports a more expensive access list when the verified variants use more gas", async () => {
  const { captured, baseline } = fixture(101_000n);
  await baseline();
  const result = await captured.compare(100_000n);
  expect(result?.comparison).toMatchObject({
    without_access_list_gas: "100000",
    with_access_list_gas: "101000",
  });
  expect(result?.selected).toBeUndefined();
});

it("does not score a list that changes the recipient balance", async () => {
  const { captured, baseline } = fixture(99_000n, true);
  await baseline();
  expect(await captured.compare(100_000n)).toBeNull();
});

it("omits a saving list if the swap fails at the wallet gas limit", async () => {
  const { captured, baseline } = fixture(99_000n, false, 200_000n);
  await baseline();
  expect(await captured.compare(100_000n)).toBeNull();
});

it("selects the larger tested gas limit when the normal margin reverts", async () => {
  const { captured, baseline } = fixture(99_000n, false, 130_000n);
  await baseline();
  const result = await captured.compare(100_000n);
  expect(result?.selected?.gas_limit).toBe("198000");
  expect(result?.comparison.with_access_list_gas).toBe("99000");
});

it("does not invalidate a wallet quote when the comparison RPC is unsupported", async () => {
  const { captured, baseline } = fixture(99_000n);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: { code: -32601 } }))
  );
  await expect(baseline()).resolves.toHaveLength(1);
  expect(await captured.compare(100_000n)).toBeNull();
});

it("trims the pinned parent and child recipients and only warm entries through 12 keys", async () => {
  const keys = Array.from({ length: 13 }, (_, i) => numberToHex(i, { size: 32 }));
  const keep: AccessList = [
    { address: sender, storageKeys: keys },
    { address: token, storageKeys: [] },
  ];
  const generated: AccessList = [
    { address: router, storageKeys: keys.slice(0, 12) },
    { address: miner, storageKeys: [] },
    { address: childMiner, storageKeys: [] },
    ...keep,
  ];
  const { captured, baseline, discovered, measured } = fixture(99_900n, false, 0n, generated);
  await baseline();
  const result = await captured.compare(100_000n);
  expect(discovered).toEqual([{ ...swap, gasPrice: "0x3" }]);
  expect(measured).toEqual([generated, keep, keep]);
  expect(result?.comparison).toMatchObject({
    variant: "trimmed",
    generated_access_list_gas: "104600",
    with_access_list_gas: "99900",
  });
  expect(result?.selected?.entries).toEqual(keep);
});

it("ignores fee and miner metadata for a different parent hash", async () => {
  const generated: AccessList = [{ address: miner, storageKeys: [] }];
  const { captured, baseline, discovered } = fixture(99_900n, false, 0n, generated, word);
  await baseline();
  const result = await captured.compare(100_000n);
  expect(discovered).toEqual([swap]);
  expect(result?.selected?.entries).toEqual(generated);
});

it("rejects access list replays with a different block fee recipient", async () => {
  const { captured, baseline } = fixture(99_900n, false, 0n, undefined, parentHash, miner);
  await baseline();
  expect(await captured.compare(100_000n)).toBeNull();
});
