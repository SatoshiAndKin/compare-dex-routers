import { describe, expect, it, vi } from "vitest";
import { encodeEventTopics, erc20Abi, toHex, type PublicClient } from "viem";
import { simulateWalletTrade } from "../wallet-simulation.js";

const wallet = "0x1111111111111111111111111111111111111111";
const input = "0x2222222222222222222222222222222222222222";
const output = "0x3333333333333333333333333333333333333333";
const proxy = "0x6666666666666666666666666666666666666666";
const intermediate = "0x5555555555555555555555555555555555555555";
const market = "0x4444444444444444444444444444444444444444";

function fixture({
  coldCap,
  zeroFirst = false,
  received = 30n,
  loggedReceived = 30n,
  spent = 10n,
  targetOutput = false,
  extraApproval = false,
  logsAvailable = true,
  plannedAllowance,
  deployments = [],
  permit2,
  intermediateDelta,
  allowIntermediateRefunds = false,
  reservationFlags = 0,
  proxyStart = 3n,
  proxyGain = 0n,
  failedTradeGas,
  tradeGasUsed = 21_000n,
  nativeBalance = 10n ** 18n,
}: {
  coldCap?: bigint;
  zeroFirst?: boolean;
  received?: bigint;
  loggedReceived?: bigint;
  spent?: bigint;
  targetOutput?: boolean;
  extraApproval?: boolean;
  logsAvailable?: boolean;
  plannedAllowance?: bigint;
  deployments?: Array<{ status: "success" | "failure"; gasUsed: bigint }>;
  permit2?: "success" | "failure";
  intermediateDelta?: bigint;
  allowIntermediateRefunds?: boolean;
  reservationFlags?: number;
  proxyStart?: bigint;
  proxyGain?: bigint;
  failedTradeGas?: bigint;
  tradeGasUsed?: bigint;
  nativeBalance?: bigint;
} = {}) {
  const log = {
    address: input,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: wallet, to: market },
    }),
    data: toHex(spent, { size: 32 }),
  };
  const logs = [
    log,
    {
      address: output,
      topics: encodeEventTopics({
        abi: erc20Abi,
        eventName: "Transfer",
        args: { from: market, to: wallet },
      }),
      data: toHex(loggedReceived, { size: 32 }),
    },
  ];
  const account = intermediateDelta === undefined ? wallet : proxy;
  if (intermediateDelta !== undefined) {
    const [from, to, value] =
      intermediateDelta > 0n
        ? ([market, wallet, intermediateDelta] as const)
        : ([wallet, market, -intermediateDelta] as const);
    for (const [payer, recipient] of [
      [from, proxy],
      [proxy, to],
    ] as const) {
      logs.push({
        address: intermediate,
        topics: encodeEventTopics({
          abi: erc20Abi,
          eventName: "Transfer",
          args: { from: payer, to: recipient },
        }),
        data: toHex(value, { size: 32 }),
      });
    }
  }
  if (proxyGain) {
    logs.push({
      address: intermediate,
      topics: encodeEventTopics({
        abi: erc20Abi,
        eventName: "Transfer",
        args: { from: market, to: proxy },
      }),
      data: toHex(proxyGain, { size: 32 }),
    });
  }
  if (plannedAllowance !== undefined)
    logs.unshift({
      address: input,
      topics: encodeEventTopics({
        abi: erc20Abi,
        eventName: "Approval",
        args: { owner: wallet, spender: market },
      }),
      data: toHex(20n, { size: 32 }),
    });
  if (extraApproval)
    logs.push({
      address: output,
      topics: encodeEventTopics({
        abi: erc20Abi,
        eventName: "Approval",
        args: { owner: wallet, spender: market },
      }),
      data: toHex(10n, { size: 32 }),
    });
  const balance = (value: bigint) => ({ status: "success", data: toHex(value, { size: 32 }) });
  const proxyBalances = (value: bigint) =>
    account === proxy ? [balance(40n), balance(1n), balance(2n), balance(value)] : [];
  const calls = [
    ...deployments,
    balance(79_000n + tradeGasUsed),
    balance(20n),
    balance(0n),
    ...(intermediateDelta === undefined ? [] : [balance(20n)]),
    ...proxyBalances(proxyStart),
    ...(plannedAllowance === undefined && coldCap === undefined
      ? []
      : [balance(zeroFirst ? 1n : 0n)]),
    ...(zeroFirst
      ? [
          {
            status: "success",
            gasUsed: 1000n,
            logs: [
              {
                address: input,
                topics: encodeEventTopics({
                  abi: erc20Abi,
                  eventName: "Approval",
                  args: { owner: wallet, spender: wallet },
                }),
                data: toHex(0n, { size: 32 }),
              },
            ],
          },
        ]
      : []),
    ...(coldCap === undefined
      ? []
      : [
          {
            status: "success",
            gasUsed: 1000n,
            logs: [
              {
                address: input,
                topics: encodeEventTopics({
                  abi: erc20Abi,
                  eventName: "Approval",
                  args: { owner: wallet, spender: wallet },
                }),
                data: toHex(coldCap, { size: 32 }),
              },
            ],
          },
        ]),
    ...(permit2 ? [{ status: permit2, gasUsed: 2_000n, logs: [] }] : []),
    { status: "success", gasUsed: tradeGasUsed, logs: logsAvailable ? logs : undefined },
    balance(
      (coldCap === undefined ? 79_000n : zeroFirst ? 77_000n : 78_000n) - (permit2 ? 2_000n : 0n)
    ),
    balance(20n - spent),
    balance(received),
    ...(intermediateDelta === undefined ? [] : [balance(20n + intermediateDelta)]),
    ...proxyBalances(proxyStart + proxyGain),
    ...(coldCap !== undefined
      ? [balance(coldCap - spent)]
      : plannedAllowance === undefined
        ? []
        : [balance(plannedAllowance)]),
  ];
  const simulateBlocks = vi.fn().mockResolvedValue([{ calls }]);
  if (failedTradeGas !== undefined) {
    const tradeIndex = deployments.length + 3;
    const failed = calls.map((call, index) =>
      index === tradeIndex ? { status: "failure", gasUsed: failedTradeGas, data: "0x" } : call
    );
    simulateBlocks.mockResolvedValueOnce([{ calls: failed }]);
  }
  if (zeroFirst)
    simulateBlocks.mockResolvedValueOnce([
      {
        calls: [...calls.slice(0, deployments.length + 4), { status: "failure" }],
      },
    ]);
  const client = {
    readContract: async () => (zeroFirst ? 1n : 0n),
    getGasPrice: async () => 1n,
    getBalance: async () => nativeBalance,
    getBlockNumber: async () => 100n,
    simulateBlocks,
  } as unknown as PublicClient;
  const simulation = simulateWalletTrade({
    client,
    swap: {
      chainId: 1,
      inputToken: input,
      outputToken: output,
      swapperAccount: wallet,
      ...(targetOutput
        ? { mode: "targetOut" as const, outputAmount: 30n }
        : { mode: "exactIn" as const, inputAmount: 10n }),
      slippageBps: 50,
    },
    tx: {
      to: account,
      data: "0x1234",
      value: 0n,
      approval: coldCap === undefined ? null : { token: input, spender: wallet },
    },
    venueDirect: coldCap !== undefined,
    inputAmount: coldCap ?? 10n,
    outputAmount: 30n,
    nativeExecutionCost: 0n,
    assets: intermediateDelta === undefined ? [input, output] : [input, intermediate, output],
    allowIntermediateRefunds,
    reservationFlags,
    approvals: plannedAllowance === undefined ? [] : [{ token: input, spender: market }],
    setup: deployments.map(() => ({ to: market, data: "0x0123" })),
    ...(permit2 && { permit2Setup: { to: market, data: "0x77889900" } }),
  });
  return { simulation, simulateBlocks };
}

describe("Flashprofits wallet simulation", () => {
  it("checks deltas against logs and simulates the gas and calldata used for signing", async () => {
    const { simulation, simulateBlocks } = fixture();
    await expect(simulation).resolves.toMatchObject({
      received: 30n,
      gas: 12_000_000n,
      gasPrice: 1n,
    });
    expect(simulateBlocks).toHaveBeenCalledTimes(1);
    const [request] = simulateBlocks.mock.lastCall ?? [];
    expect(request).toMatchObject({ blockNumber: 100n, traceTransfers: true });
    expect(request.blocks[0].calls[3]).toEqual({
      from: wallet,
      to: wallet,
      data: "0x1234",
      value: 0n,
      gas: 12_000_000n,
      gasPrice: 1n,
    });
  });

  it("counts each deployment before the wallet snapshot and swap", async () => {
    const { simulation, simulateBlocks } = fixture({
      deployments: [
        { status: "success", gasUsed: 70_000n },
        { status: "success", gasUsed: 30_000n },
      ],
    });
    await expect(simulation).resolves.toMatchObject({
      received: 30n,
      gasUsed: 21_000n,
      setupGasUsed: 100_000n,
    });
    const [request] = simulateBlocks.mock.lastCall ?? [];
    expect(request.blocks[0].calls.slice(0, 2)).toEqual(
      Array(2).fill({ from: wallet, to: market, data: "0x0123", gasPrice: 1n })
    );
  });

  it.each([
    { nativeBalance: 6_000_000n, expectedLimit: 6_000_000n, tradeGasUsed: 5_900_000n },
    { nativeBalance: 20_000_000n, expectedLimit: 12_000_000n, tradeGasUsed: 8_450_009n },
  ])("completes AmountFlow within the first affordable gas limit", async (options) => {
    const { simulation, simulateBlocks } = fixture(options);
    await expect(simulation).resolves.toMatchObject({
      gas: options.expectedLimit,
      gasUsed: options.tradeGasUsed,
      received: 30n,
    });
    expect(simulateBlocks).toHaveBeenCalledTimes(1);
    expect(simulateBlocks.mock.lastCall?.[0].blocks[0].calls[3].gas).toBe(options.expectedLimit);
  });

  it("keeps the direct venue simulation limit at 5M", async () => {
    const { simulation, simulateBlocks } = fixture({ coldCap: 10n });
    await expect(simulation).resolves.toMatchObject({ gas: 5_000_000n });
    expect(simulateBlocks).toHaveBeenCalledTimes(1);
  });

  it("reports an AmountFlow revert without repeating the simulation", async () => {
    const { simulation, simulateBlocks } = fixture({ failedTradeGas: 11_900_000n });
    await expect(simulation).rejects.toThrow("Exact wallet transaction did not complete");
    expect(simulateBlocks).toHaveBeenCalledTimes(1);
  });

  it("rejects a below-floor AmountFlow trade on its only simulation", async () => {
    const { simulation, simulateBlocks } = fixture({ received: 28n, loggedReceived: 28n });
    await expect(simulation).rejects.toThrow("Simulated trade amounts differ from the request");
    expect(simulateBlocks).toHaveBeenCalledTimes(1);
  });

  it("rejects first-trade gas if a setup transaction fails", async () => {
    await expect(
      fixture({
        deployments: [{ status: "failure", gasUsed: 70_000n }],
      }).simulation
    ).rejects.toThrow("deployment failed in simulation");
  });

  it("accepts a logged allowance consumed by an observed transfer without a second Approval", async () => {
    await expect(fixture({ plannedAllowance: 10n }).simulation).resolves.toMatchObject({
      received: 30n,
    });
  });

  it("accepts one reserved intermediate atom only on first use", async () => {
    const firstUse = { intermediateDelta: 0n, proxyStart: 0n, proxyGain: 1n, reservationFlags: 4 };
    await expect(fixture(firstUse).simulation).resolves.toMatchObject({ sent: 10n, received: 30n });
    for (const change of [
      { reservationFlags: 0 },
      { reservationFlags: 2 },
      { proxyGain: 2n },
      { proxyStart: 1n },
    ]) {
      await expect(fixture({ ...firstUse, ...change }).simulation).rejects.toThrow(
        "unexpected balances"
      );
    }
  });

  it("accepts a positive Exact Input refund with matching balance and transfer evidence", async () => {
    await expect(
      fixture({ intermediateDelta: 7n, allowIntermediateRefunds: true }).simulation
    ).resolves.toMatchObject({ sent: 10n, received: 30n });
  });

  it("rejects an intermediate debit even when refunds are permitted", async () => {
    await expect(
      fixture({ intermediateDelta: -7n, allowIntermediateRefunds: true }).simulation
    ).rejects.toThrow("unexpected balances");
  });

  it("rejects a short final output even when the intermediate refund is valid", async () => {
    await expect(
      fixture({
        intermediateDelta: 7n,
        allowIntermediateRefunds: true,
        loggedReceived: 28n,
        received: 28n,
      }).simulation
    ).rejects.toThrow("Simulated trade amounts differ from the request");
  });

  it("accepts positive slippage for a guarded target-output trade", async () => {
    await expect(
      fixture({ targetOutput: true, loggedReceived: 31n, received: 31n }).simulation
    ).resolves.toMatchObject({ received: 31n });
  });

  it.each([{ loggedReceived: 29n, received: 29n }, { spent: 11n }])(
    "rejects a guarded target-output shortfall or excess spend %o",
    async (options) => {
      await expect(fixture({ targetOutput: true, ...options }).simulation).rejects.toThrow(
        "Simulated trade amounts differ from the request"
      );
    }
  );

  it("accepts exact receipt at the maximum spend", async () => {
    await expect(fixture({ targetOutput: true }).simulation).resolves.toMatchObject({
      received: 30n,
    });
  });

  it.each([
    [{ received: 29n }, "do not match the transfer logs"],
    [{ extraApproval: true }, "unexpected allowance"],
    [{ logsAvailable: false }, "did not complete in simulation"],
    [{ plannedAllowance: 9n }, "not supported by its logs"],
    [{ plannedAllowance: 21n }, "not supported by its logs"],
  ] as const)("blocks missing or inconsistent evidence for %o", async (options, error) => {
    await expect(fixture(options).simulation).rejects.toThrow(error);
  });
});

it("accepts a successful cold venue approval with unused allowance", async () => {
  await expect(fixture({ coldCap: 11n, targetOutput: true }).simulation).resolves.toMatchObject({
    received: 30n,
    approvalGasUsed: 1000n,
  });
});

it("simulates and prices the reset when an existing allowance cannot be replaced", async () => {
  const { simulation, simulateBlocks } = fixture({
    coldCap: 11n,
    targetOutput: true,
    zeroFirst: true,
  });
  await expect(simulation).resolves.toMatchObject({
    sent: 10n,
    approvalReset: true,
    approvalGasUsed: 2000n,
  });
  expect(simulateBlocks).toHaveBeenCalledTimes(2);
});

it("simulates the token allowance reset and approval before the Permit2 permission and trade", async () => {
  const { simulation, simulateBlocks } = fixture({
    coldCap: 10n,
    zeroFirst: true,
    permit2: "success",
  });
  await expect(simulation).resolves.toMatchObject({
    approvalReset: true,
    approvalGasUsed: 2_000n,
    setupGasUsed: 2_000n,
  });
  expect(simulateBlocks.mock.calls[1]?.[0].blocks[0].calls.slice(4, 8)).toEqual([
    expect.objectContaining({ to: input }),
    expect.objectContaining({ to: input }),
    expect.objectContaining({ to: market, data: "0x77889900" }),
    expect.objectContaining({ to: wallet, data: "0x1234" }),
  ]);
});

it("distinguishes rejected Permit2 permission from swap failure", async () => {
  const { simulation } = fixture({ coldCap: 10n, permit2: "failure" });
  await expect(simulation).rejects.toThrow("Simulated Permit2 router approval failed");
});
