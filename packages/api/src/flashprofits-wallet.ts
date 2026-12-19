import {
  decodeFunctionResult,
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
import {
  sharedContracts as guardedContracts,
  walletFactory as guardedFactory,
} from "./flashprofits-guarded-factory.generated.js";
import {
  sharedContracts as sizedContracts,
  walletFactory as sizedFactory,
} from "./flashprofits-sized-factory.generated.js";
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
  [...sharedContracts, ...guardedContracts, ...sizedContracts].map((contract) => [
    contract.address.toLowerCase(),
    contract,
  ])
);
const factorySpec = { ...walletFactory, label: "shared wallet factory" };

export type ExecutionWallet = {
  kind: "delegation" | "executor";
  account: Address;
  interpreter?: Address;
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
  const code = await client.getCode({ address: walletFactory.deployer });
  if (!code || code === "0x" || keccak256(code) !== walletFactory.deployerCodeHash)
    throw new FlashprofitsSetupError("The Flashprofits contract deployer could not be verified.");
  return contracts.map((contract) => ({
    to: walletFactory.deployer,
    data: contract.deploymentData,
    contract: {
      kind: "shared",
      address: contract.address,
      code_hash: contract.codeHash,
      deployer_code_hash: walletFactory.deployerCodeHash,
      label: contract.label,
    },
  }));
}

export async function flashprofitsRouteSetups(
  client: PublicClient,
  requiredContracts: Address[]
): Promise<WalletSetup[]> {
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

export async function flashprofitsWallet(
  client: PublicClient,
  wallet: Address,
  guarded = false
): Promise<WalletBinding> {
  const delegationCode = `0xef0100${flashAccount.slice(2)}`;
  const walletCode = client.getCode({ address: wallet });
  const sized =
    process.env.FLASHPROFITS_SIZED_WALLET === "true" &&
    (await walletCode)?.toLowerCase() !== delegationCode;
  const interpreter = sized
    ? sizedFactory.interpreter
    : guarded
      ? guardedFactory.interpreter
      : amountFlow;
  const interpreterSpec = sharedByAddress.get(interpreter);
  if (!interpreterSpec)
    throw new FlashprofitsSetupError("The AmountFlow interpreter is not configured.");
  const [code, hasInterpreter] = await Promise.all([
    walletCode,
    contractExists(client, interpreterSpec),
  ]);
  const missingShared = hasInterpreter ? [] : [interpreterSpec];

  const delegatedCode =
    code?.toLowerCase() === delegationCode
      ? await client.getCode({ address: flashAccount })
      : undefined;
  if (delegatedCode && keccak256(delegatedCode) === flashAccountHash) {
    const steps = missingShared.length ? await deploySharedContracts(client, missingShared) : [];
    return withSetup(
      { kind: "delegation", account: wallet, ...(guarded && { interpreter }) },
      steps
    );
  }

  const factoryAddress = guarded || sized ? undefined : process.env.FLASHPROFITS_WALLET_FACTORY;
  const factoryCodeHash =
    guarded || sized ? undefined : process.env.FLASHPROFITS_WALLET_FACTORY_CODE_HASH?.toLowerCase();
  const override = Boolean(factoryAddress || factoryCodeHash);
  let factory: SharedContract = sized
    ? { ...sizedFactory, label: "sized wallet factory" }
    : guarded
      ? { ...guardedFactory, label: factorySpec.label }
      : factorySpec;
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
  const hasFactory = await contractExists(client, factory);
  if (!hasFactory) {
    if (override)
      throw new FlashprofitsSetupError("The configured Flashprofits factory has no deployed code.");
    missingShared.push(factory);
  }
  const steps = missingShared.length ? await deploySharedContracts(client, missingShared) : [];
  // Flashprofits verifies the sized proxy and its interpreter at the quote block.
  if (sized && steps[0]) return { kind: "setup", action: steps[0] };
  if (hasFactory)
    return walletExecutor(
      client,
      factory.address,
      wallet,
      steps,
      guarded || sized ? interpreter : undefined,
      sized
    );

  const first = steps[0];
  if (!first) throw new FlashprofitsSetupError("Flashprofits factory deployment is unavailable.");
  // The factory address is deterministic. Read its executor address after
  // deploying it in RPC simulation, without changing on-chain state.
  const account = await executorAfterDeploy(client, wallet, factory.address, steps).catch(
    () => undefined
  );
  if (!account) return { kind: "setup", action: first };
  steps.push(createExecutor(factory.address, account, interpreter));
  return withSetup({ kind: "executor", account, ...(guarded && { interpreter }) }, steps);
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
  factory: Address,
  wallet: Address,
  steps: WalletSetup[],
  guardedInterpreter?: Address,
  requiresDeployedProxy = false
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
  const expectedInterpreter = guardedInterpreter ?? amountFlow;
  if (interpreter.toLowerCase() !== expectedInterpreter)
    throw new FlashprofitsSetupError("The Flashprofits factory uses a different interpreter.");
  const execution: ExecutionWallet = {
    kind: "executor",
    account,
    ...(guardedInterpreter && { interpreter: guardedInterpreter }),
  };
  const executorCode = await client.getCode({ address: account });
  if (!executorCode || executorCode === "0x") {
    const create = createExecutor(factory, account, expectedInterpreter);
    if (requiresDeployedProxy) return { kind: "setup", action: steps[0] ?? create };
    return withSetup(execution, [...steps, create]);
  }
  const [owner, executorInterpreter] = await Promise.all([
    client.readContract({ address: account, abi: executorAbi, functionName: "owner" }),
    client.readContract({ address: account, abi: executorAbi, functionName: "interpreter" }),
  ]);
  if (
    owner.toLowerCase() !== wallet.toLowerCase() ||
    executorInterpreter.toLowerCase() !== expectedInterpreter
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
  deadlineBlock?: bigint
) {
  if (wallet.kind === "delegation")
    return {
      to: wallet.account,
      data: encodeFunctionData({
        abi: delegatedAbi,
        functionName: "transientExecute",
        args: [
          0n,
          deadlineBlock ?? maxUint256,
          wallet.interpreter ?? amountFlow,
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
