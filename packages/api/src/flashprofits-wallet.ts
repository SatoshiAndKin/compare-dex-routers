import {
  concatHex,
  getContractAddress,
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
  walletFactory: contract.extend({
    execution: z.literal("yolo-wallet"),
    interpreter: address,
    implementation: address,
    implementationCodeHash: hash,
  }),
  sharedContracts: z.array(contract.extend({ label: z.string().min(1) })).min(1),
});

type WalletContracts = z.infer<typeof registry>;
type SharedContract = WalletContracts["sharedContracts"][number];

export function parseWalletContracts(data: unknown): WalletContracts {
  const result = registry.safeParse(data);
  if (!result.success) throw new FlashprofitsSetupError("Invalid Flashprofits wallet contracts.");
  const { walletFactory, sharedContracts } = result.data;
  if (
    getContractAddress({ from: walletFactory.address, nonce: 2n }) !== walletFactory.implementation
  )
    throw new FlashprofitsSetupError("Invalid YOLO factory child addresses.");
  const addresses = new Set<Address>([walletFactory.implementation]);
  for (const spec of [walletFactory, ...sharedContracts]) {
    if (addresses.has(spec.address))
      throw new FlashprofitsSetupError("Duplicate Flashprofits contract address.");
    addresses.add(spec.address);
    const predicted = getCreate2Address({
      from: deployer,
      salt: slice(spec.deploymentData, 0, 32),
      bytecode: slice(spec.deploymentData, 32),
    });
    if (predicted !== spec.address)
      throw new FlashprofitsSetupError("Invalid Flashprofits contract deployment.");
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
  "function implementation() view returns (address)",
  "function create() returns (address)",
]);
const executorAbi = parseAbi(["function owner() view returns (address)"]);
const walletTradeAbi = parseAbi([
  "function execute(address inputToken,uint256 inputAmount,address outputToken,bytes plan) payable returns (uint256)",
]);

type WalletSetup = NonNullable<QuoteResult["wallet_setup"]>;
export type ExecutionWallet = {
  kind: "executor";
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
  const url = new URL("/api/v3/wallet-contracts", baseUrl);
  const existing = pending.get(url.href);
  if (existing) return existing;
  const request = downloadContracts(url).finally(() => pending.delete(url.href));
  pending.set(url.href, request);
  return request;
}

export async function walletContracts(baseUrl: string): Promise<WalletContracts> {
  const url = new URL("/api/v3/wallet-contracts", baseUrl);
  const entry = cached.get(url.href);
  return entry && entry.expiresAt > Date.now() ? entry.contracts : refreshWalletContracts(baseUrl);
}

export async function flashprofitsWallet(
  client: PublicClient,
  wallet: Address,
  baseUrl: string,
  signal?: AbortSignal
): Promise<WalletBinding> {
  signal?.throwIfAborted();
  const contracts = await walletContracts(baseUrl);
  signal?.throwIfAborted();
  return bindFlashprofitsWallet(client, wallet, contracts);
}

export async function bindFlashprofitsWallet(
  client: PublicClient,
  wallet: Address,
  contracts: WalletContracts
): Promise<WalletBinding> {
  const { walletFactory, sharedContracts } = contracts;
  const interpreter = walletFactory.interpreter;
  const interpreterSpec = sharedContracts.find((spec) => spec.address === interpreter);
  if (!interpreterSpec)
    throw new FlashprofitsSetupError("The AmountFlow interpreter is not configured.");
  const factory = { ...walletFactory, label: "YOLO wallet factory" };
  const [hasInterpreter, hasFactory] = await Promise.all([
    contractExists(client, interpreterSpec),
    contractExists(client, factory),
  ]);
  const missingShared = hasInterpreter ? [] : [interpreterSpec];
  if (!hasFactory) missingShared.push(factory);
  const steps = missingShared.length ? await deploySharedContracts(client, missingShared) : [];

  // LibClone's 45-byte runtime with a 20-byte immutable owner suffix.
  const code = concatHex([
    "0x363d3d373d3d3d363d73",
    factory.implementation,
    "0x5af43d82803e903d91602b57fd5bf3",
    wallet,
  ]);
  const account = getCreate2Address({
    from: factory.address,
    salt: zeroHash,
    bytecode: concatHex(["0x6100413d81600a3d39f3", code]),
  });
  const execution: ExecutionWallet = {
    kind: "executor",
    account,
    interpreter,
    sharedContracts,
  };
  const create = {
    to: factory.address,
    data: encodeFunctionData({ abi: factoryAbi, functionName: "create" }),
    contract: { kind: "executor" as const, address: account, code_hash: keccak256(code) },
  };
  if (!hasFactory) return withSetup(execution, [...steps, create]);

  const [
    reportedAccount,
    reportedInterpreter,
    reportedImplementation,
    implementationCode,
    executorCode,
  ] = await Promise.all([
    client.readContract({
      address: factory.address,
      abi: factoryAbi,
      functionName: "executorOf",
      args: [wallet],
    }),
    client.readContract({ address: factory.address, abi: factoryAbi, functionName: "interpreter" }),
    client.readContract({
      address: factory.address,
      abi: factoryAbi,
      functionName: "implementation",
    }),
    client.getCode({ address: factory.implementation }),
    client.getCode({ address: account }),
  ]);
  if (
    getAddress(reportedAccount) !== account ||
    getAddress(reportedInterpreter) !== interpreter ||
    getAddress(reportedImplementation) !== factory.implementation ||
    !implementationCode ||
    keccak256(implementationCode) !== factory.implementationCodeHash
  )
    throw new FlashprofitsSetupError("The YOLO factory children could not be verified.");

  if (!executorCode || executorCode === "0x") return withSetup(execution, [...steps, create]);
  const owner = await client.readContract({
    address: account,
    abi: executorAbi,
    functionName: "owner",
  });
  if (executorCode.toLowerCase() !== code.toLowerCase() || getAddress(owner) !== getAddress(wallet))
    throw new FlashprofitsSetupError("The YOLO wallet account could not be verified.");
  return withSetup(execution, steps);
}

function withSetup(wallet: ExecutionWallet, steps: WalletSetup[]): WalletBinding {
  return steps[0] ? { kind: "setup", action: steps[0], planned: { wallet, steps } } : wallet;
}

export function flashprofitsTransaction(
  wallet: ExecutionWallet,
  swap: SwapParams,
  inputAmount: bigint,
  nativeExecutionCost: bigint,
  plan: Hex,
  deadlineBlock: bigint
) {
  if (
    !plan.startsWith("0x04") ||
    plan.length < 142 ||
    BigInt(slice(plan, 38, 70)) !== deadlineBlock
  )
    throw new FlashprofitsSetupError("The YOLO wallet plan has no matching block deadline.");
  const nativeInput = isNativeToken(swap.inputToken);
  return {
    to: wallet.account,
    data: encodeFunctionData({
      abi: walletTradeAbi,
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
