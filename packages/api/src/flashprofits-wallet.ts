import {
  decodeFunctionResult,
  encodeFunctionData,
  encodeAbiParameters,
  getCreate2Address,
  getAddress,
  slice,
  zeroHash,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { isNativeToken, type SwapParams } from "@spandex/core";
import type { QuoteResult } from "./quote-response.js";
import { z } from "zod";

// The mainnet CREATE2 deployer is independent of the Flashprofits release.
const deployer = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const deployerCodeHash = "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => getAddress(value.toLowerCase()))
  .refine((value) => value !== zeroAddress);
const hash = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x[0-9a-f]{64}$/.test(value) && value !== zeroHash
);
const contract = z.object({
  address,
  codeHash: hash,
  deploymentData: z.custom<Hex>(
    (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2}){33,}$/.test(value)
  ),
});
const registry = z.object({
  chainId: z.literal(1),
  flashAccount: address,
  flashAccountHash: hash,
  walletFactory: contract.extend({ interpreter: address }),
  sharedContracts: z.array(contract.extend({ label: z.string().min(1) })).min(1),
});

type WalletContracts = z.infer<typeof registry>;
type SharedContract = WalletContracts["sharedContracts"][number];

export function parseWalletContracts(data: unknown): WalletContracts {
  const result = registry.safeParse(data);
  if (!result.success) throw new FlashprofitsSetupError("Invalid Flashprofits wallet contracts.");
  const { walletFactory, sharedContracts, flashAccount } = result.data;
  const addresses = new Set([flashAccount]);
  for (const spec of [walletFactory, ...sharedContracts]) {
    const predicted = getCreate2Address({
      from: deployer,
      salt: slice(spec.deploymentData, 0, 32),
      bytecode: slice(spec.deploymentData, 32),
    });
    if (predicted !== spec.address || addresses.has(spec.address))
      throw new FlashprofitsSetupError("Invalid Flashprofits contract deployment.");
    addresses.add(spec.address);
  }
  const argument = encodeAbiParameters([{ type: "address" }], [walletFactory.interpreter]);
  if (
    !sharedContracts.some(({ address }) => address === walletFactory.interpreter) ||
    !walletFactory.deploymentData.toLowerCase().endsWith(argument.slice(2))
  )
    throw new FlashprofitsSetupError("Invalid Flashprofits factory interpreter.");
  return result.data;
}

const factoryAbi = parseAbi([
  "function executorOf(address wallet) view returns (address)",
  "function interpreter() view returns (address)",
  "function create() returns (address)",
]);
const executorAbi = parseAbi([
  "function owner() view returns (address)",
  "function interpreter() view returns (address)",
  "function execute(address inputToken,uint256 inputAmount,address outputToken,bytes plan) payable returns (uint256)",
]);
const delegatedAbi = parseAbi([
  "function transientExecute(uint256 tip,uint256 deadline,address target,bytes data) returns (bytes)",
]);
const amountFlowAbi = parseAbi(["function execute(bytes plan) payable returns (uint256)"]);

type WalletSetup = NonNullable<QuoteResult["wallet_setup"]>;
export type ExecutionWallet = {
  kind: "delegation" | "executor";
  account: Address;
  interpreter: Address;
  sharedContracts: SharedContract[];
};

export type WalletBinding =
  | ExecutionWallet
  | {
      kind: "setup";
      action: WalletSetup;
      planned?: { wallet: ExecutionWallet; steps: WalletSetup[] };
    }
  | { kind: "blocked"; reason: string };

export class FlashprofitsSetupError extends Error {}

async function contractExists(client: PublicClient, contract: SharedContract): Promise<boolean> {
  const code = await client.getCode({ address: contract.address });
  if (!code || code === "0x") return false;
  if (keccak256(code) !== contract.codeHash)
    throw new FlashprofitsSetupError(
      `Unexpected code at the Flashprofits ${contract.label} address ${contract.address}.`
    );
  return true;
}

async function deploySharedContracts(
  client: PublicClient,
  contracts: SharedContract[]
): Promise<WalletSetup[]> {
  const code = await client.getCode({ address: deployer });
  if (!code || code === "0x" || keccak256(code) !== deployerCodeHash)
    throw new FlashprofitsSetupError("The Flashprofits contract deployer could not be verified.");
  return contracts.map((contract) => ({
    to: deployer,
    data: contract.deploymentData,
    contract: {
      kind: "shared",
      address: contract.address,
      code_hash: contract.codeHash,
      deployer_code_hash: deployerCodeHash,
      label: contract.label,
    },
  }));
}

export async function flashprofitsRouteSetups(
  client: PublicClient,
  requiredContracts: Address[],
  sharedContracts: SharedContract[]
): Promise<WalletSetup[]> {
  const sharedByAddress = new Map(
    sharedContracts.map((spec) => [spec.address.toLowerCase(), spec])
  );
  const contracts = [...new Set(requiredContracts.map((address) => address.toLowerCase()))].map(
    (address) => {
      const contract = sharedByAddress.get(address);
      if (!contract)
        throw new FlashprofitsSetupError(`Unknown Flashprofits route contract ${address}.`);
      return contract;
    }
  );
  const deployed = await Promise.all(contracts.map((contract) => contractExists(client, contract)));
  const missing = contracts.filter((_, index) => !deployed[index]);
  return missing.length ? deploySharedContracts(client, missing) : [];
}

const lifetimeMs = 60 * 60 * 1000;
const cached = new Map<string, { contracts: WalletContracts; expiresAt: number }>();
const pending = new Map<string, Promise<WalletContracts>>();

async function downloadContracts(url: URL): Promise<WalletContracts> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    redirect: "error",
    cache: "no-store",
    // A cancelled quote must not cancel other wallets waiting for the same response.
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok)
    throw new FlashprofitsSetupError("Flashprofits wallet contracts are unavailable.");
  const contracts = parseWalletContracts(await response.json());
  cached.set(url.href, { contracts, expiresAt: Date.now() + lifetimeMs });
  return contracts;
}

export function refreshWalletContracts(baseUrl: string): Promise<WalletContracts> {
  const url = new URL("/api/v2/wallet-contracts", baseUrl);
  const existing = pending.get(url.href);
  if (existing) return existing;
  const request = downloadContracts(url).finally(() => pending.delete(url.href));
  pending.set(url.href, request);
  return request;
}

export async function flashprofitsWallet(
  client: PublicClient,
  wallet: Address,
  baseUrl: string,
  signal?: AbortSignal
): Promise<WalletBinding> {
  signal?.throwIfAborted();
  const url = new URL("/api/v2/wallet-contracts", baseUrl);
  const entry = cached.get(url.href);
  const contracts =
    entry && entry.expiresAt > Date.now() ? entry.contracts : await refreshWalletContracts(baseUrl);
  signal?.throwIfAborted();
  return bindFlashprofitsWallet(client, wallet, contracts);
}

export async function bindFlashprofitsWallet(
  client: PublicClient,
  wallet: Address,
  contracts: WalletContracts
): Promise<WalletBinding> {
  const { flashAccount, flashAccountHash, walletFactory, sharedContracts } = contracts;
  const delegationCode = `0xef0100${flashAccount.slice(2).toLowerCase()}`;
  const interpreter = walletFactory.interpreter;
  const interpreterSpec = sharedContracts.find((spec) => spec.address === interpreter);
  if (!interpreterSpec)
    throw new FlashprofitsSetupError("The AmountFlow interpreter is not configured.");
  const [code, hasInterpreter] = await Promise.all([
    client.getCode({ address: wallet }),
    contractExists(client, interpreterSpec),
  ]);
  const missingShared = hasInterpreter ? [] : [interpreterSpec];

  const delegatedCode =
    code?.toLowerCase() === delegationCode
      ? await client.getCode({ address: flashAccount })
      : undefined;
  if (delegatedCode && keccak256(delegatedCode) === flashAccountHash) {
    const steps = missingShared.length ? await deploySharedContracts(client, missingShared) : [];
    return withSetup({ kind: "delegation", account: wallet, interpreter, sharedContracts }, steps);
  }

  const factory = { ...walletFactory, label: "shared wallet factory" };
  const hasFactory = await contractExists(client, factory);
  if (!hasFactory) missingShared.push(factory);
  const steps = missingShared.length ? await deploySharedContracts(client, missingShared) : [];
  if (hasFactory) return walletExecutor(client, contracts, wallet, steps);

  const first = steps[0];
  if (!first) throw new FlashprofitsSetupError("Flashprofits factory deployment is unavailable.");
  // The factory address is deterministic. Read its executor address after
  // deploying it in RPC simulation, without changing on-chain state.
  const account = await executorAfterDeploy(client, wallet, factory.address, steps).catch(
    () => undefined
  );
  if (!account) return { kind: "setup", action: first };
  steps.push(createExecutor(factory.address, account, interpreter));
  return withSetup({ kind: "executor", account, interpreter, sharedContracts }, steps);
}

function withSetup(wallet: ExecutionWallet, steps: WalletSetup[]): WalletBinding {
  return steps[0] ? { kind: "setup", action: steps[0], planned: { wallet, steps } } : wallet;
}

function createExecutor(factory: Address, account: Address, interpreter: Address): WalletSetup {
  return {
    to: factory,
    data: encodeFunctionData({ abi: factoryAbi, functionName: "create" }),
    contract: { kind: "executor", address: account, interpreter },
  };
}

async function executorAfterDeploy(
  client: PublicClient,
  wallet: Address,
  factory: Address,
  steps: WalletSetup[]
): Promise<Address> {
  const deployments = steps.map(({ to, data }) => ({
    from: wallet,
    to: to as Address,
    data: data as Hex,
  }));
  const [block] = await client.simulateBlocks({
    blocks: [
      {
        calls: [
          ...deployments,
          {
            from: wallet,
            to: factory,
            data: encodeFunctionData({
              abi: factoryAbi,
              functionName: "executorOf",
              args: [wallet],
            }),
          },
        ],
      },
    ],
  });
  const calls = block?.calls;
  const prediction = calls?.at(-1);
  if (
    !calls ||
    !prediction ||
    calls.length !== deployments.length + 1 ||
    calls.some((call) => call.status !== "success")
  ) {
    throw new FlashprofitsSetupError("Flashprofits deployments could not be simulated.");
  }
  const account = decodeFunctionResult({
    abi: factoryAbi,
    functionName: "executorOf",
    data: prediction.data,
  });
  if (account === zeroAddress)
    throw new FlashprofitsSetupError("The predicted Flashprofits executor is invalid.");
  return account;
}

async function walletExecutor(
  client: PublicClient,
  contracts: WalletContracts,
  wallet: Address,
  steps: WalletSetup[]
): Promise<WalletBinding> {
  const { address: factory, interpreter: expectedInterpreter } = contracts.walletFactory;
  const [interpreter, account] = await Promise.all([
    client.readContract({ address: factory, abi: factoryAbi, functionName: "interpreter" }),
    client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "executorOf",
      args: [wallet],
    }),
  ]);
  if (interpreter.toLowerCase() !== expectedInterpreter.toLowerCase())
    throw new FlashprofitsSetupError("The Flashprofits factory uses a different interpreter.");
  const execution: ExecutionWallet = {
    kind: "executor",
    account,
    interpreter: expectedInterpreter,
    sharedContracts: contracts.sharedContracts,
  };
  const executorCode = await client.getCode({ address: account });
  if (!executorCode || executorCode === "0x") {
    const create = createExecutor(factory, account, expectedInterpreter);
    return withSetup(execution, [...steps, create]);
  }
  const [owner, executorInterpreter] = await Promise.all([
    client.readContract({ address: account, abi: executorAbi, functionName: "owner" }),
    client.readContract({ address: account, abi: executorAbi, functionName: "interpreter" }),
  ]);
  if (
    owner.toLowerCase() !== wallet.toLowerCase() ||
    executorInterpreter.toLowerCase() !== expectedInterpreter.toLowerCase()
  )
    throw new FlashprofitsSetupError("The Flashprofits wallet executor could not be verified.");
  return withSetup(execution, steps);
}

export function flashprofitsTransaction(
  wallet: ExecutionWallet,
  swap: SwapParams,
  inputAmount: bigint,
  nativeExecutionCost: bigint,
  plan: Hex,
  deadlineBlock: bigint
) {
  if (wallet.kind === "delegation")
    return {
      to: wallet.account,
      data: encodeFunctionData({
        abi: delegatedAbi,
        functionName: "transientExecute",
        args: [
          0n,
          deadlineBlock,
          wallet.interpreter,
          encodeFunctionData({ abi: amountFlowAbi, functionName: "execute", args: [plan] }),
        ],
      }),
      value: 0n,
      approval: null,
    };
  const nativeInput = isNativeToken(swap.inputToken);
  return {
    to: wallet.account,
    data: encodeFunctionData({
      abi: executorAbi,
      functionName: "execute",
      args: [
        nativeInput ? zeroAddress : swap.inputToken,
        inputAmount,
        isNativeToken(swap.outputToken) ? zeroAddress : swap.outputToken,
        plan,
      ],
    }),
    value: nativeExecutionCost + (nativeInput ? inputAmount : 0n),
    approval: nativeInput ? null : { token: swap.inputToken, spender: wallet.account },
  };
}
