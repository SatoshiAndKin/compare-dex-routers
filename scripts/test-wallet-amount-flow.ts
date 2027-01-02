import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  maxUint256,
  parseAbi,
  size,
  slice,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { mainnet } from "viem/chains";
import { fetchFlashprofitsPrices } from "../packages/api/src/flashprofits.js";
import {
  bindFlashprofitsWallet,
  parseWalletContracts,
} from "../packages/api/src/flashprofits-wallet.js";
const fixture = fileURLToPath(new URL("../e2e/wallet-amount-flow/", import.meta.url));
const contracts = parseWalletContracts(
  JSON.parse(readFileSync(join(fixture, "yolo-wallet-contracts.json"), "utf8"))
);
const { walletFactory } = contracts;
const legacyContracts = JSON.parse(
  readFileSync(join(fixture, "wallet-contracts.json"), "utf8")
) as {
  flashAccounts: { address: Address; codeHash: Hex; deploymentData?: Hex }[];
};
const [current, historical] = legacyContracts.flashAccounts;
const deploymentData = current?.deploymentData;
assert(current && deploymentData && historical);
const input = "0x1111111111111111111111111111111111111111";
const intermediate = "0x2222222222222222222222222222222222222222";
const router = "0x7a250d5630b4cf539739df2c5dacb4c659f2488d";
const SCALE = 10n ** 18n;
const funding = 100_000n;
const cap = 100_500n;
const highRate = (SCALE * 9950n) / 10_000n;
const slippageBps = 50;
const depositAbi = parseAbi([
  "function deposit(uint256 amount, address recipient) returns (uint256)",
]);
const routerAbi = parseAbi([
  "function swapExactTokensForTokens(uint256 amount, uint256 minimum, address[] path, address recipient, uint256 deadline) returns (uint256[])",
]);

const cases = [
  {
    name: "V2 spends the full overfill",
    artifact: "Ledger",
    output: "0x3333333333333333333333333333333333333333",
    target: router,
    quoted: 181_322n,
    walletOutput: 197_662n,
    spent: 110_000n,
    refund: 0n,
    curve: true,
  },
  {
    name: "ERC-4626 spends the full larger deposit",
    artifact: "ProportionalVault",
    output: "0x6666666666666666666666666666666666666666",
    target: "0x6666666666666666666666666666666666666666",
    quoted: 100_000n,
    walletOutput: 110_000n,
    spent: 110_000n,
    refund: 0n,
    curve: false,
  },
  {
    name: "CDR accepts an unsupported hop's positive refund",
    artifact: "CappedVenue",
    output: "0x4444444444444444444444444444444444444444",
    target: "0x4444444444444444444444444444444444444444",
    quoted: 100_000n,
    walletOutput: 100_000n,
    spent: 100_000n,
    refund: 10_000n,
    curve: false,
  },
] as const;
type Case = (typeof cases)[number];

const word = (value: bigint) => toHex(value, { size: 32 });
const byte = (value: number) => toHex(value, { size: 1 });

const compactNumber = (value: bigint): Hex => {
  const magnitude = word(value)
    .slice(2)
    .replace(/^(00)+/, "");
  return concatHex([byte(magnitude.length / 2), `0x${magnitude}`]);
};
const HAS_INPUT_CAP = 0x40;
const HAS_RATE_FLOOR = 0x80;

function callStep(leg: {
  from: number;
  target: Address;
  token: Address;
  output: Address;
  account: Address;
  calldata: Hex;
  rate: bigint;
  minimum: bigint;
  capped?: boolean;
  curve?: boolean;
}): Hex[] {
  if (!leg.curve) {
    const payload = [slice(leg.calldata, 0, 4)];
    const words = (size(leg.calldata) - 36) / 32;
    payload.push(byte(words));
    for (let i = 0; i < words; i++) {
      const start = 36 + 32 * i;
      const value = slice(leg.calldata, start, start + 32)
        .slice(2)
        .replace(/^(00)+/, "");
      payload.push(byte(value.length / 2), `0x${value}`);
    }
    const packed = concatHex(payload);
    return [
      concatHex(["0x0a", leg.token, leg.target]),
      concatHex([
        "0x13",
        byte((leg.from << 4) | (leg.from + 1)),
        "0xff00", // Inline target, patch at ABI word zero.
        byte(2 | HAS_RATE_FLOOR | (leg.capped ? HAS_INPUT_CAP : 0)),
        compactNumber(leg.minimum),
        leg.target,
        ...(leg.capped ? [compactNumber(funding)] : []),
        compactNumber(leg.rate),
        "0x01", // Observe an ERC-20 balance change.
        leg.account,
        leg.output,
        toHex(0x800000 + size(packed), { size: 3 }),
        packed,
      ]),
    ];
  }
  // Replay the Flashprofits v4 wallet wire format against the registered interpreter.
  const operation = concatHex([
    "0x07",
    leg.token,
    ...[1_000_000n, 2_000_000n, 997n, 1000n, 50n].map(word),
  ]);
  return [
    concatHex([
      operation,
      byte(leg.from),
      byte(leg.from + 1),
      word(SCALE),
      word(leg.rate),
      word(leg.minimum),
      leg.target,
      leg.capped ? "0x0600" : "0x0200",
      ...(leg.capped ? [word(funding)] : []),
      "0x010004", // One patch at calldata offset 4.
      leg.token,
      "0x0201",
      leg.account,
      leg.output, // Measure the ERC-20 balance change.
      "0x00",
      toHex(size(leg.calldata), { size: 3 }),
      leg.calldata,
    ]),
  ];
}

function walletPlan(
  scenario: Case,
  account: Address,
  owner: Address,
  deadline: bigint,
  exactOutput: boolean
) {
  const payout = exactOutput
    ? scenario.quoted
    : (scenario.quoted * BigInt(10_000 - slippageBps)) / 10_000n;
  const checkpoint = (id: number, token: Address, address: Address) =>
    concatHex(["0x00", byte(id), "0x01", address, token]);
  const deposit = encodeFunctionData({
    abi: depositAbi,
    functionName: "deposit",
    args: [maxUint256, account],
  });
  const proxy = account.toLowerCase() !== owner.toLowerCase();
  const steps = [
    checkpoint(0, scenario.output, owner),
    ...(proxy ? [checkpoint(1, scenario.output, account)] : []),
    ...(proxy && scenario.refund ? [checkpoint(2, intermediate, account)] : []),
    ...callStep({
      from: 0,
      target: intermediate,
      token: input,
      output: intermediate,
      account,
      calldata: deposit,
      rate: exactOutput ? 0n : highRate,
      minimum: exactOutput ? 110_000n : 99_500n,
      capped: exactOutput,
    }),
    ...callStep({
      from: 1,
      target: scenario.target,
      token: intermediate,
      output: scenario.output,
      account,
      calldata: scenario.curve
        ? encodeFunctionData({
            abi: routerAbi,
            functionName: "swapExactTokensForTokens",
            args: [maxUint256, payout, [intermediate, scenario.output], account, maxUint256],
          })
        : deposit,
      minimum: payout,
      rate: scenario.curve ? 0n : highRate,
      curve: scenario.curve,
      capped: scenario.refund !== 0n,
    }),
    ...(proxy && scenario.refund ? [concatHex(["0x0602", owner])] : []),
    concatHex([proxy ? "0x08010002" : "0x08000002", word(payout)]),
  ];
  return concatHex([
    "0x04030002",
    word(exactOutput ? cap : funding),
    toHex(steps.length, { size: 2 }),
    word(deadline),
    ...steps,
  ]);
}

async function startAnvil() {
  const child = spawn(
    "anvil",
    ["--host", "127.0.0.1", "--port", "0", "--chain-id", "1", "--hardfork", "prague"],
    {
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Anvil did not start"));
    }, 10_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Anvil exited: ${code}`));
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const match = stdout.match(/Listening on 127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    });
  });
  return { child, url };
}

await test("registered AmountFlow wallet on Anvil", { timeout: 120_000 }, async (suite) => {
  const build = mkdtempSync(join(tmpdir(), "wallet-amount-flow-"));
  suite.after(() => rmSync(build, { recursive: true, force: true }));
  execFileSync(
    "forge",
    [
      "build",
      join(fixture, "Fixture.sol"),
      "--root",
      fixture,
      "--out",
      build,
      "--cache-path",
      join(build, "cache"),
      "--no-cache",
      "--use",
      "solar",
      "--evm-version",
      "prague",
      "--quiet",
    ],
    { stdio: "inherit" }
  );

  const { child, url } = await startAnvil();
  suite.after(() => {
    child.kill();
  });
  const transport = http(url);
  const client = createPublicClient({ chain: mainnet, transport });
  const control = createTestClient({ mode: "anvil", chain: mainnet, transport });
  const sender = createWalletClient({ chain: mainnet, transport });
  const [owner] = await sender.getAddresses();
  assert(owner);

  async function install(address: Address, name: string) {
    const artifact = JSON.parse(
      readFileSync(join(build, "Fixture.sol", `${name}.json`), "utf8")
    ) as {
      deployedBytecode: { object: Hex };
    };
    await control.setCode({ address, bytecode: artifact.deployedBytecode.object });
  }
  await install(input, "Ledger");
  await install(intermediate, "OverfillVault");
  await install(router, "CurveRouter");
  await install("0xca11bde05977b3631167028862be2a173976ca11", "BalanceProbe");
  for (const scenario of cases) await install(scenario.output, scenario.artifact);

  async function send(to: Address, data: Hex, value = 0n) {
    const hash = await sender.sendTransaction({
      account: owner,
      to,
      value,
      data,
      gas: 16_000_000n,
    });
    assert.equal((await client.waitForTransactionReceipt({ hash })).status, "success");
  }
  const balance = (token: Address, who: Address) =>
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [who],
    });
  const mint = (token: Address, who: Address, amount: bigint) =>
    send(
      token,
      encodeFunctionData({
        abi: parseAbi(["function mint(address,uint256)"]),
        args: [who, amount],
      })
    );

  for (const setup of ["interpreter", "factory", "proxy"]) {
    const binding = await bindFlashprofitsWallet(client, owner, contracts);
    assert(binding.kind === "setup", `expected ${setup} setup`);
    if (setup === "factory") assert.equal(binding.action.data, walletFactory.deploymentData);
    await send(binding.action.to as Address, binding.action.data as Hex);
  }
  const wallet = await bindFlashprofitsWallet(client, owner, contracts);
  assert(wallet.kind === "executor" && wallet.interpreter === walletFactory.interpreter);
  const proxy = wallet.account;
  await mint(input, owner, cap + 1n);
  await mint(intermediate, proxy, 19n);
  await send("0x4e59b44847b379578588920cA78FbF26c0B4956C", deploymentData);
  const runtime = await client.getCode({ address: current.address });
  assert(runtime);
  assert.equal(keccak256(runtime), current.codeHash);
  const legacy = readFileSync(join(fixture, "flash-account-v0.hex"), "utf8").trim() as Hex;
  assert.equal(keccak256(legacy), historical.codeHash);
  await control.setCode({ address: historical.address, bytecode: legacy });
  const account = proxy;
  let head = await client.getBlock({ blockTag: "latest" });
  let deadline = head.number + 3n;

  // CDR sees the same checked execution shape as a bound Flashprofits quote.
  // The private backend's planner and route bounds are tested in its required Nextest suite.
  const quoteServer = createServer((request, response) => {
    const query = new URL(request.url ?? "/", "http://127.0.0.1");
    if (query.pathname === "/api/v3/wallet-contracts") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(contracts));
      return;
    }
    const exactOutput = query.searchParams.has("outputAmount");
    const scenario = cases.find(({ output }) => output === query.searchParams.get("outputToken"));
    if (
      query.pathname !== "/api/v3/swap-quote" ||
      query.searchParams.get("inputToken") !== input ||
      !scenario ||
      query.searchParams.get("executionAccount")?.toLowerCase() !== account.toLowerCase() ||
      query.searchParams.get("walletOwner")?.toLowerCase() !== owner.toLowerCase() ||
      (exactOutput
        ? query.searchParams.get("outputAmount") !== scenario.quoted.toString()
        : query.searchParams.get("inputAmount") !== funding.toString()) ||
      query.searchParams.get("slippageBps") !== String(slippageBps)
    ) {
      response.writeHead(400).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        blockNumber: Number(head.number),
        blockHash: head.hash,
        routers: [
          { id: "amount-flow-highs", name: "Flashprofits HiGHS" },
          { id: "single-hop-direct", name: "Flashprofits Direct" },
        ],
        "amount-flow-highs": {
          status: "quoted",
          route: {
            inputAmount: funding.toString(),
            outputAmount: scenario.quoted.toString(),
            ...(exactOutput && { maxInputAmount: cap.toString() }),
            deadlineBlock: Number(deadline),
            nodes: [input, intermediate, scenario.output].map((token) => ({ token })),
            legs: [
              {
                inputToken: input,
                outputToken: intermediate,
                inputAmount: funding.toString(),
                source: "upstream",
              },
              {
                inputToken: intermediate,
                outputToken: scenario.output,
                inputAmount: funding.toString(),
                source: scenario.name,
              },
            ],
            execution: {
              account,
              plan: walletPlan(scenario, account, owner, deadline, exactOutput),
              nativeExecutionCost: "0",
              requiredContracts: [walletFactory.interpreter],
              approvals: [
                { token: input, spender: intermediate },
                { token: intermediate, spender: scenario.target },
              ],
            },
          },
        },
        "single-hop-direct": { status: "unavailable", reason: "fixture uses two hops" },
      })
    );
  });
  quoteServer.listen(0, "127.0.0.1");
  await once(quoteServer, "listening");
  suite.after(() => {
    quoteServer.closeAllConnections();
    quoteServer.close();
  });
  const listening = quoteServer.address();
  assert(listening && typeof listening !== "string");

  for (const kind of ["executor", "v0", "v2"] as const) {
    if (kind !== "executor") {
      const target = kind === "v0" ? historical.address : current.address;
      await control.setCode({ address: owner, bytecode: concatHex(["0xef0100", target]) });
      if (kind === "v2") {
        const version = await client.readContract({
          address: owner,
          abi: parseAbi(["function version() pure returns (string)"]),
          functionName: "version",
        });
        assert.equal(version, "2.0.0");
      }
      const boundWallet = await bindFlashprofitsWallet(client, owner, contracts);
      assert(boundWallet.kind === "executor");
      assert.equal(boundWallet.account, account);
      head = await client.getBlock({ blockTag: "latest" });
      deadline = head.number + 3n;
    }
    for (const [index, scenario] of [...cases, cases[2]].entries()) {
      const exactOutput = index === cases.length;
      await suite.test(
        `${kind}: ${exactOutput ? "Exact Output with unused funding" : scenario.name}`,
        async () => {
          const before = await control.snapshot();
          try {
            const [result] = await fetchFlashprofitsPrices(
              `http://127.0.0.1:${listening.port}`,
              {
                ...(exactOutput
                  ? { mode: "targetOut", outputAmount: scenario.quoted }
                  : { mode: "exactIn", inputAmount: funding }),
                chainId: 1,
                inputToken: input,
                outputToken: scenario.output,
                swapperAccount: owner,
                slippageBps,
              },
              undefined,
              client,
              undefined,
              undefined,
              account
            );
            assert(
              result?.success && result.walletExecution && result.walletSimulation,
              result?.success
                ? String(result.walletSimulationError ?? result.wallet_setup_error)
                : String(result?.error)
            );
            assert.equal(result.walletSimulation.inputAmount, funding);
            assert.equal(result.walletSimulation.outputAmount, scenario.walletOutput);
            const { to, data, value, approval } = result.walletExecution;
            assert.deepEqual(approval, { token: input, spender: proxy });
            assert.equal(to.toLowerCase(), account.toLowerCase());
            if (approval) {
              await send(
                input,
                encodeFunctionData({
                  abi: erc20Abi,
                  functionName: "approve",
                  args: [approval.spender, exactOutput ? cap : funding],
                })
              );
            }
            await send(to as Address, data as Hex, BigInt(value));
            assert.equal(await balance(intermediate, scenario.target), scenario.spent);
            assert.equal(await balance(intermediate, owner), scenario.refund);
            assert.equal(await balance(intermediate, proxy), 19n);
            assert.equal(await balance(scenario.output, owner), scenario.walletOutput);
            assert.equal(await balance(input, owner), cap + 1n - funding);
          } finally {
            await control.revert({ id: before });
          }
        }
      );
    }
  }
});
