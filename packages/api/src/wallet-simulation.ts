import { isNativeToken, type SwapParams } from "@spandex/core";
import {
  decodeEventLog,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  parseAbi,
  stringToHex,
  zeroAddress,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import type { flashprofitsTransaction } from "./flashprofits-wallet.js";

const native = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const WALLET_TRADE_GAS_LIMIT = 5_000_000n;
const AMOUNT_FLOW_GAS_LIMIT = 12_000_000n;
const multicall = "0xca11bde05977b3631167028862be2a173976ca11";
const balanceAbi = parseAbi(["function getEthBalance(address owner) view returns (uint256)"]);
const approvalTopic = keccak256(stringToHex("Approval(address,address,uint256)"));
const transferTopic = keccak256(stringToHex("Transfer(address,address,uint256)"));
const wrapped = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const wrapAbi = parseAbi([
  "event Deposit(address indexed owner, uint256 value)",
  "event Withdrawal(address indexed owner, uint256 value)",
]);
const wrapTopics = new Set([
  keccak256(stringToHex("Deposit(address,uint256)")),
  keccak256(stringToHex("Withdrawal(address,uint256)")),
]);

type Transaction = ReturnType<typeof flashprofitsTransaction>;
type Call = {
  from?: Address;
  to: Address;
  data: Hex;
  value?: bigint;
  gas?: bigint;
  gasPrice?: bigint;
};
type Pair = { token: Address; spender: Address };
type Probe = { call: Call; id: string };

function asset(token: Address): Address {
  return isNativeToken(token) ? native : (token.toLowerCase() as Address);
}

function balance(owner: Address, token: Address): Probe {
  return {
    id: `${owner}:${token}`,
    call:
      token === native
        ? { to: multicall, data: encodeFunctionData({ abi: balanceAbi, args: [owner] }) }
        : {
            to: token,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
          },
  };
}

function allowance(owner: Address, pair: Pair): Probe {
  return {
    id: `${owner}:${pair.token.toLowerCase()}:${pair.spender.toLowerCase()}`,
    call: {
      to: pair.token,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "allowance",
        args: [owner, pair.spender],
      }),
    },
  };
}

function snapshot(probes: Probe[], results: ReadonlyArray<{ status: string; data: Hex }>) {
  if (probes.length !== results.length) throw new Error("Wallet simulation is missing state reads");
  return new Map(
    probes.map((probe, index) => {
      const read = results[index];
      if (read?.status !== "success" || read.data.length !== 66)
        throw new Error("Wallet simulation did not return verified balances and allowances");
      return [probe.id, BigInt(read.data)];
    })
  );
}

function expectedEffects(logs: Log[], protectedAccounts: Set<string>, probes: Set<string>) {
  const amounts = new Map<string, bigint>();
  const approvals = new Map<string, bigint>();
  const movements: string[] = [];
  const outbound = new Map<string, bigint>();
  const credit = (owner: string, token: Address, delta: bigint) => {
    if (!protectedAccounts.has(owner)) return;
    const id = `${owner}:${token}`;
    if (!probes.has(id)) throw new Error("Simulation found a transfer of an unexpected asset");
    amounts.set(id, (amounts.get(id) ?? 0n) + delta);
  };
  for (const log of logs) {
    const topic = log.topics[0];
    const token = asset(log.address);
    if (token === wrapped && topic && wrapTopics.has(topic)) {
      const event = decodeEventLog({
        abi: wrapAbi,
        data: log.data,
        topics: log.topics,
        strict: true,
      });
      const owner = event.args.owner.toLowerCase();
      if (protectedAccounts.has(owner)) {
        const delta = event.eventName === "Deposit" ? event.args.value : -event.args.value;
        credit(owner, token, delta);
        movements.push(`${token}:${owner}:${event.eventName}:${event.args.value}`);
      }
      continue;
    }
    if (topic !== transferTopic && topic !== approvalTopic) continue;
    const participants = log.topics.slice(1, 3).map((address) => `0x${address.slice(-40)}`);
    if (!participants.some((address) => protectedAccounts.has(address))) continue;
    const decoded = decodeEventLog({
      abi: erc20Abi,
      data: log.data,
      topics: log.topics,
      strict: true,
    });
    if (decoded.eventName === "Transfer") {
      const { from, to, value } = decoded.args;
      const owner = from.toLowerCase();
      credit(owner, token, -value);
      credit(to.toLowerCase(), token, value);
      if (protectedAccounts.has(owner)) {
        const key = `${owner}:${token}`;
        outbound.set(key, (outbound.get(key) ?? 0n) + value);
      }
      movements.push(`${token}:${from.toLowerCase()}:${to.toLowerCase()}:${value}`);
    } else if (decoded.eventName === "Approval") {
      const { owner, spender, value } = decoded.args;
      if (!protectedAccounts.has(owner.toLowerCase())) continue;
      const id = `${owner.toLowerCase()}:${token}:${spender.toLowerCase()}`;
      if (!probes.has(id)) throw new Error("Simulation found an unexpected allowance change");
      approvals.set(id, value);
    }
  }
  return { amounts, approvals, movements, outbound };
}

function readState(state: Map<string, bigint>, id: string): bigint {
  const value = state.get(id);
  if (value === undefined) throw new Error("Wallet simulation is missing a state read");
  return value;
}

function checkBalances(args: {
  probes: Probe[];
  before: Map<string, bigint>;
  after: Map<string, bigint>;
  amounts: Map<string, bigint>;
  allowed: Set<string>;
  refundOnly: Set<string>;
  reservations: Set<string>;
  gasPayer: string;
  fees: bigint;
}) {
  for (const { id } of args.probes) {
    const fee = id === args.gasPayer ? args.fees : 0n;
    const delta = readState(args.after, id) - readState(args.before, id) + fee;
    if (delta !== (args.amounts.get(id) ?? 0n))
      throw new Error("Wallet balance changes do not match the transfer logs");
    if (delta === 1n && args.reservations.has(id) && readState(args.before, id) === 0n) continue;
    if (delta !== 0n && !args.allowed.has(id) && !(delta > 0n && args.refundOnly.has(id)))
      throw new Error("Simulation left unexpected balances in the wallet or executor");
  }
}

function checkAllowances(args: {
  probes: Probe[];
  before: Map<string, bigint>;
  after: Map<string, bigint>;
  expected: Map<string, bigint>;
  outbound: Map<string, bigint>;
  funding?: string;
  approvedFunding?: bigint;
}) {
  const effects: string[] = [];
  for (const { id } of args.probes) {
    const logged = args.expected.get(id);
    const previous = readState(args.before, id);
    const current = readState(args.after, id);
    if (id === args.funding) {
      if (
        current > (args.approvedFunding ?? previous) ||
        (logged !== undefined && current !== logged)
      )
        throw new Error("Unexpected wallet funding allowance after simulation");
    } else {
      const baseline = logged ?? previous;
      const ownerToken = id.slice(0, id.lastIndexOf(":"));
      const transferred = args.outbound.get(ownerToken) ?? 0n;
      // ERC-20 transferFrom can consume an allowance without emitting Approval.
      if (current > baseline || baseline - current > transferred)
        throw new Error("Simulation allowance change is not supported by its logs");
      if (logged !== undefined || current !== previous) effects.push(`${id}:${current}`);
    }
  }
  return effects.sort();
}

export class WalletOutputShortfall extends Error {
  constructor(readonly missing: bigint) {
    super("Simulated trade amounts differ from the request: output below minimum");
  }
}

function checkTradeAmounts(args: {
  amounts: Map<string, bigint>;
  wallet: Address;
  swap: SwapParams;
  inputAmount: bigint;
  outputAmount: bigint;
  nativeExecutionCost: bigint;
  allowNativeRefund?: boolean;
}) {
  const { amounts, wallet, swap, inputAmount, outputAmount, nativeExecutionCost } = args;
  const input = asset(swap.inputToken);
  const output = asset(swap.outputToken);
  const nativeDelta = amounts.get(`${wallet}:${native}`) ?? 0n;
  if (
    input !== native &&
    output !== native &&
    ((nativeDelta > 0n && !args.allowNativeRefund) || -nativeDelta > nativeExecutionCost)
  )
    throw new Error("Unexpected native currency transfer");
  const sent = -(amounts.get(`${wallet}:${input}`) ?? 0n);
  const received = amounts.get(`${wallet}:${output}`) ?? 0n;
  const maximum = inputAmount + (input === native ? nativeExecutionCost : 0n);
  const minimum =
    swap.mode === "targetOut"
      ? swap.outputAmount
      : (outputAmount * BigInt(10_000 - swap.slippageBps)) / 10_000n;
  if (
    sent <= 0n ||
    sent > maximum ||
    (swap.mode === "exactIn" && sent < inputAmount) ||
    received <= 0n
  )
    throw new Error("Simulated trade amounts differ from the request");
  if (received < minimum) throw new WalletOutputShortfall(minimum - received);
  return { sent, received };
}

export async function simulateWalletTrade(args: {
  client: PublicClient;
  swap: SwapParams;
  tx: Transaction;
  inputAmount: bigint;
  outputAmount: bigint;
  nativeExecutionCost: bigint;
  assets: Address[];
  approvals: Pair[];
  venueDirect?: boolean;
  allowIntermediateRefunds?: boolean;
  reservationFlags?: number;
  setup?: ReadonlyArray<{ to: Address; data: Hex }>;
  permit2Setup?: { to: Address; data: Hex };
}) {
  const { client, swap, tx, inputAmount, outputAmount, nativeExecutionCost } = args;
  const wallet = swap.swapperAccount.toLowerCase() as Address;
  const account = args.venueDirect ? wallet : (tx.to.toLowerCase() as Address);
  const owners = new Set([wallet, account]);
  const input = asset(swap.inputToken);
  const output = asset(swap.outputToken);
  const assets = new Set<Address>([native, input, output, ...args.assets.map(asset)]);
  const refundOnly = new Set(
    args.allowIntermediateRefunds
      ? args.assets
          .map(asset)
          .filter((token) => token !== input && token !== output)
          .map((token) => `${wallet}:${token}`)
      : []
  );
  const reservations = new Set<string>();
  if (!args.venueDirect && args.reservationFlags) {
    for (const token of assets) {
      if (token === native) continue;
      const flag = token === input ? 1 : token === output ? 2 : 4;
      if (args.reservationFlags & flag) reservations.add(`${account}:${token}`);
    }
  }
  const balanceProbes = [...owners].flatMap((owner) =>
    [...assets].map((token) => balance(owner, token))
  );
  const allowanceProbes = args.approvals.map((pair) => allowance(account, pair));
  const funding = tx.approval && allowance(wallet, tx.approval);
  if (funding) allowanceProbes.push(funding);
  const probes = [
    ...new Map([...balanceProbes, ...allowanceProbes].map((probe) => [probe.id, probe])).values(),
  ];
  const calls = probes.map(({ call }) => ({ ...call, from: zeroAddress }));
  const [gasPrice, blockNumber, funded, nativeBalance] = await Promise.all([
    client.getGasPrice(),
    client.getBlockNumber({ cacheTime: 0 }),
    tx.approval
      ? client.readContract({
          address: tx.approval.token,
          abi: erc20Abi,
          functionName: "allowance",
          args: [wallet, tx.approval.spender],
        })
      : Promise.resolve(inputAmount),
    client.getBalance({ address: wallet }),
  ]);
  const approve: Call[] =
    tx.approval && funded < inputAmount
      ? [
          {
            from: wallet,
            to: tx.approval.token,
            gasPrice,
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [tx.approval.spender, inputAmount],
            }),
          },
        ]
      : [];
  const setup = (args.setup ?? []).map(({ to, data }) => ({ from: wallet, to, data, gasPrice }));
  if (gasPrice <= 0n || nativeBalance <= tx.value)
    throw new Error("Wallet has insufficient native balance for simulation");
  const affordableGas = (nativeBalance - tx.value) / gasPrice;
  const gasLimit = args.venueDirect ? WALLET_TRADE_GAS_LIMIT : AMOUNT_FLOW_GAS_LIMIT;
  const gas = affordableGas < gasLimit ? affordableGas : gasLimit;
  const trade = { from: wallet, to: tx.to, data: tx.data, value: tx.value, gasPrice };
  const permits = args.permit2Setup ? [{ ...args.permit2Setup, from: wallet, gasPrice }] : [];
  const simulate = async (approvals: Call[]) => {
    const [block] = await client.simulateBlocks({
      blockNumber,
      traceTransfers: true,
      blocks: [
        { calls: [...setup, ...calls, ...approvals, ...permits, { ...trade, gas }, ...calls] },
      ],
    });
    return block?.calls;
  };
  const approvalIndex = setup.length + calls.length;
  let results = await simulate(approve);
  const approvalReset = Boolean(
    args.venueDirect &&
    tx.approval &&
    funded > 0n &&
    approve.length &&
    results?.[approvalIndex]?.status === "failure"
  );
  if (approvalReset && tx.approval) {
    const reset = {
      ...approve[0],
      from: wallet,
      to: tx.approval.token,
      gasPrice,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [tx.approval.spender, 0n],
      }),
    };
    approve.unshift(reset);
    results = await simulate(approve);
  }
  const permitIndex = approvalIndex + approve.length;
  const tradeIndex = permitIndex + permits.length;
  if (!results || results.length !== tradeIndex + 1 + calls.length)
    throw new Error("Wallet simulation returned an incomplete call sequence");
  const deployments = results.slice(0, setup.length);
  if (deployments.some((deployment) => deployment.status !== "success" || deployment.gasUsed <= 0n))
    throw new Error("Flashprofits deployment failed in simulation");
  const approvals = results.slice(approvalIndex, permitIndex);
  if (approvals.some((approval) => approval.status !== "success"))
    throw new Error("Simulated funding approval failed");
  const permit = permits.length ? results[permitIndex] : undefined;
  if (permits.length && (permit?.status !== "success" || permit.gasUsed <= 0n))
    throw new Error("Simulated Permit2 router approval failed");
  const permitGas = permit?.gasUsed ?? 0n;
  const setupGasUsed =
    deployments.reduce((sum, deployment) => sum + deployment.gasUsed, 0n) + permitGas;
  const execution = results[tradeIndex];
  if (execution?.status !== "success" || !execution.logs || execution.gasUsed <= 0n) {
    const selector = execution?.data?.slice(0, 10);
    const reason = selector && /^0x[0-9a-f]{8}$/i.test(selector) ? ` (${selector})` : "";
    throw new Error(`Exact wallet transaction did not complete in simulation${reason}`);
  }
  const before = snapshot(probes, results.slice(setup.length, setup.length + calls.length));
  const after = snapshot(probes, results.slice(tradeIndex + 1));
  const tracked = new Set(before.keys());
  const observed = expectedEffects(execution.logs ?? [], owners, tracked);
  for (const [index, approval] of approvals.entries()) {
    if (!approval.logs || !funding) throw new Error("Simulation is missing funding approval logs");
    const changes = expectedEffects(approval.logs, owners, tracked);
    if (
      changes.movements.length ||
      changes.approvals.size !== 1 ||
      changes.approvals.get(funding.id) !== (approvalReset && index === 0 ? 0n : inputAmount)
    )
      throw new Error("Simulated funding approval had unexpected effects");
  }
  const approvalGasUsed = approvals.reduce((gas, approval) => gas + approval.gasUsed, 0n);
  const fees = (execution.gasUsed + approvalGasUsed + permitGas) * gasPrice;
  const gasPayer = `${wallet}:${native}`;
  checkBalances({
    probes: balanceProbes,
    before,
    after,
    amounts: observed.amounts,
    allowed: new Set([`${wallet}:${input}`, `${wallet}:${output}`, gasPayer]),
    refundOnly,
    reservations,
    gasPayer,
    fees,
  });
  const allowanceEffects = checkAllowances({
    probes: allowanceProbes,
    before,
    after,
    expected: observed.approvals,
    outbound: observed.outbound,
    funding: funding?.id,
    approvedFunding: approvals.length ? inputAmount : undefined,
  });
  const { sent, received } = checkTradeAmounts({
    amounts: observed.amounts,
    wallet,
    swap,
    inputAmount,
    outputAmount,
    nativeExecutionCost,
    allowNativeRefund: refundOnly.has(gasPayer),
  });
  const effects = keccak256(
    stringToHex(
      JSON.stringify([
        ...observed.movements,
        ...allowanceEffects,
        sent.toString(),
        received.toString(),
      ])
    )
  );
  return {
    effects,
    gas,
    gasPrice,
    gasUsed: execution.gasUsed,
    approvalGasUsed,
    approvalReset,
    sent,
    setupGasUsed,
    received,
  };
}
