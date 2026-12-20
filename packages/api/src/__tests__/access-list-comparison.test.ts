import { afterEach, expect, it, vi } from "vitest";
import { createPublicClient, custom, numberToHex, type Hex } from "viem";
import { captureSwapSimulation } from "../access-list-comparison.js";

const sender = "0x1111111111111111111111111111111111111111";
const router = "0x2222222222222222222222222222222222222222";
const token = "0x3333333333333333333333333333333333333333";
const parentHash = `0x${"a".repeat(64)}`;
const slot = `0x${"b".repeat(64)}`;
const word = `0x${"0".repeat(63)}1`;
const approval = { from: sender, to: token, data: "0x095ea7b3" } as const;
const swap = { from: sender, to: router, data: "0xe21fd0e9", gasPrice: "0x2" } as const;
const balance = { from: sender, to: token, data: "0x70a08231" } as const;

function fixture(gas: bigint, changedBalance = false, minimumGasLimit = 0n) {
  const call = (gasUsed: Hex, returnData: Hex = "0x") => ({
    status: "0x1",
    gasUsed,
    returnData,
    logs: [],
  });
  const makeBlock = (listed: boolean, gasLimit?: Hex) => ({
    number: "0x11",
    timestamp: "0x22",
    parentHash,
    calls: [
      call("0x7530"),
      {
        ...call(listed ? numberToHex(gas) : "0x186a0", listed ? "0x02" : "0x01"),
        status: gasLimit && BigInt(gasLimit) < minimumGasLimit ? "0x0" : "0x1",
      },
      call("0x5208", listed && changedBalance ? "0x0a" : "0x0b"),
    ],
  });
  const client = createPublicClient({
    transport: custom({ request: async () => [makeBlock(false)] }),
  });
  const captured = captureSwapSimulation(client, swap, { rpcUrl: "https://rpc.example" });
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
      return Response.json({ result: { accessList: [{ address: token, storageKeys: [slot] }] } });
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
    return Response.json({
      result: [makeBlock(Boolean(calls[1].accessList), calls[1].gas)],
    });
  });
  vi.stubGlobal("fetch", fetch);
  return {
    captured,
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
