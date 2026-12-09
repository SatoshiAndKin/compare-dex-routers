import {
  encodeFunctionData,
  getAddress,
  isAddress,
  keccak256,
  maxUint256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { isNativeToken, type SwapParams } from "@spandex/core";
import type { QuoteResult } from "./quote-response.js";
import { sharedContracts, walletFactory } from "./flashprofits-wallet-factory.generated.js";

// Mainnet deployment identities from Flashprofits contracts/flashprofits-7702/deployments.toml.
const amountFlow = walletFactory.interpreter;

const flashAccount = "0xe0c3dcf7ea00847400b63b39008b00005900f08f";
const flashAccountHash = "0x903c0ba125e59e49743f477134f4a8b3b37a8600de342a35ac6680cfa7258aaf";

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
type SharedContract = { address: Address; codeHash: Hex; deploymentData: Hex; label: string };
const sharedByAddress = new Map<string, SharedContract>(
  sharedContracts.map((contract) => [contract.address.toLowerCase(), contract])
);
const factorySpec = { ...walletFactory, label: "shared wallet factory" };

export type WalletBinding =
  | { kind: "delegation" | "executor"; account: Address }
  | { kind: "setup"; action: WalletSetup }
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

async function deployShared(client: PublicClient, contract: SharedContract): Promise<WalletSetup> {
  const code = await client.getCode({ address: walletFactory.deployer });
  if (!code || code === "0x" || keccak256(code) !== walletFactory.deployerCodeHash)
    throw new FlashprofitsSetupError("The Flashprofits contract deployer could not be verified.");
  return {
    to: walletFactory.deployer,
    data: contract.deploymentData,
    contract: {
      kind: "shared",
      address: contract.address,
      code_hash: contract.codeHash,
      deployer_code_hash: walletFactory.deployerCodeHash,
      label: contract.label,
    },
  };
}

export async function flashprofitsRouteSetup(
  client: PublicClient,
  requiredContracts: Address[]
): Promise<WalletSetup | null> {
  const contracts = [...new Set(requiredContracts.map((address) => address.toLowerCase()))].map(
    (address) => {
      const contract = sharedByAddress.get(address);
      if (!contract)
        throw new FlashprofitsSetupError(`Unknown Flashprofits route contract ${address}.`);
      return contract;
    }
  );
  const deployed = await Promise.all(contracts.map((contract) => contractExists(client, contract)));
  const missing = contracts.find((_, index) => !deployed[index]);
  return missing ? deployShared(client, missing) : null;
}

export async function flashprofitsWallet(
  client: PublicClient,
  wallet: Address
): Promise<WalletBinding> {
  const interpreterSpec = sharedByAddress.get(amountFlow);
  if (!interpreterSpec)
    throw new FlashprofitsSetupError("The AmountFlow interpreter is not configured.");
  const [walletCode, hasInterpreter] = await Promise.all([
    client.getCode({ address: wallet }),
    contractExists(client, interpreterSpec),
  ]);
  if (!hasInterpreter)
    return { kind: "setup", action: await deployShared(client, interpreterSpec) };

  if (walletCode?.toLowerCase() === `0xef0100${flashAccount.slice(2)}`) {
    const delegatedCode = await client.getCode({ address: flashAccount });
    if (delegatedCode && keccak256(delegatedCode) === flashAccountHash)
      return { kind: "delegation", account: wallet };
  }

  const factoryAddress = process.env.FLASHPROFITS_WALLET_FACTORY;
  const factoryCodeHash = process.env.FLASHPROFITS_WALLET_FACTORY_CODE_HASH?.toLowerCase();
  const override = Boolean(factoryAddress || factoryCodeHash);
  let factory: SharedContract = factorySpec;
  if (override) {
    if (
      !factoryAddress ||
      !isAddress(factoryAddress) ||
      !factoryCodeHash ||
      !/^0x[0-9a-f]{64}$/.test(factoryCodeHash)
    )
      throw new FlashprofitsSetupError("The Flashprofits factory override is invalid.");
    factory = {
      ...factorySpec,
      address: getAddress(factoryAddress),
      codeHash: factoryCodeHash as Hex,
    };
  }
  if (!(await contractExists(client, factory))) {
    if (override)
      throw new FlashprofitsSetupError("The configured Flashprofits factory has no deployed code.");
    return { kind: "setup", action: await deployShared(client, factory) };
  }
  return walletExecutor(client, factory.address, wallet);
}

async function walletExecutor(
  client: PublicClient,
  factory: Address,
  wallet: Address
): Promise<WalletBinding> {
  const [interpreter, account] = await Promise.all([
    client.readContract({ address: factory, abi: factoryAbi, functionName: "interpreter" }),
    client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "executorOf",
      args: [wallet],
    }),
  ]);
  if (interpreter.toLowerCase() !== amountFlow)
    throw new FlashprofitsSetupError("The Flashprofits factory uses a different interpreter.");
  const executorCode = await client.getCode({ address: account });
  if (!executorCode || executorCode === "0x")
    return {
      kind: "setup",
      action: {
        to: factory,
        data: encodeFunctionData({ abi: factoryAbi, functionName: "create" }),
        contract: { kind: "executor", address: account, interpreter },
      },
    };
  const [owner, executorInterpreter] = await Promise.all([
    client.readContract({ address: account, abi: executorAbi, functionName: "owner" }),
    client.readContract({ address: account, abi: executorAbi, functionName: "interpreter" }),
  ]);
  if (
    owner.toLowerCase() !== wallet.toLowerCase() ||
    executorInterpreter.toLowerCase() !== amountFlow
  )
    throw new FlashprofitsSetupError("The Flashprofits wallet executor could not be verified.");
  return { kind: "executor", account };
}

export function flashprofitsTransaction(
  wallet: Extract<WalletBinding, { kind: "delegation" | "executor" }>,
  swap: SwapParams,
  inputAmount: bigint,
  nativeExecutionCost: bigint,
  plan: Hex
) {
  if (wallet.kind === "delegation")
    return {
      to: wallet.account,
      data: encodeFunctionData({
        abi: delegatedAbi,
        functionName: "transientExecute",
        args: [
          0n,
          maxUint256,
          amountFlow,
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
