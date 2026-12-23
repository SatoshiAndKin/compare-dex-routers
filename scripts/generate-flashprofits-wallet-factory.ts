import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import {
  bytesToHex,
  concatHex,
  getAddress,
  getContractAddress,
  getCreate2Address,
  hexToBytes,
  keccak256,
  padHex,
  type Address,
  type Hex,
} from "viem";

const [project, mode] = process.argv.slice(2);
const guarded = mode === "--guarded";
const sized = mode === "--sized";
if (!guarded && !sized) throw new Error("Choose --guarded or --sized");
if (!project) throw new Error("Pass the path to a built Flashprofits flashprofits-7702 project");

const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: project,
  encoding: "utf8",
}).trim();
const deployer = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const deployerCodeHash = "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";
const deployments = readFileSync(join(project, "deployments.toml"), "utf8");

function manifestHex(manifest: string, key: string): Hex {
  const value = manifest.match(new RegExp(`^${key}\\s*=\\s*"(0x[0-9a-fA-F]+)"`, "m"))?.[1];
  if (!value) throw new Error(`Missing deployment manifest value: ${key}`);
  return value.toLowerCase() as Hex;
}

function verifyDeployment(key: string, spec: { address: Address; codeHash: Hex }) {
  if (
    spec.address.toLowerCase() !== manifestHex(deployments, key) ||
    spec.codeHash !== manifestHex(deployments, `${key}_runtime_code_hash`)
  )
    throw new Error(`${key} does not match Flashprofits deployments.toml`);

  const count = hexToBytes(spec.address).filter((byte) => byte === 0).length;
  const readNumber = (suffix: string) =>
    Number(
      deployments.match(new RegExp(`^${key}_zero_byte_${suffix}\\s*=\\s*(\\d+)\\s*$`, "m"))?.[1]
    );
  const target = readNumber("target");
  if (!(target >= 7 && count >= target && count === readNumber("count")))
    throw new Error(`${key} does not meet the deployment zero-byte target`);
}

type Artifact = {
  abi: { type: string; inputs?: { type: string }[] }[];
  bytecode: { object: Hex };
  deployedBytecode: {
    object: Hex;
    immutableReferences?: Record<string, { start: number; length: number }[]>;
  };
  ast: { nodes: { name?: string; nodes?: { id: number; name?: string; mutability?: string }[] }[] };
};

function deployment(
  source: string,
  name: string,
  salt: Hex,
  constructorArgs: Address[] = [],
  immutables: Record<string, Address | ((address: Address) => Address)> = {}
) {
  const artifactPath =
    name === "SizedWalletAmountFlowExecutor"
      ? join(project, "..", "..", "flashprofits-rs", "abi", `${name}.json`)
      : join(project, "out", source, `${name}.json`);
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as Artifact;
  const inputs = artifact.abi.find((entry) => entry.type === "constructor")?.inputs ?? [];
  if (inputs.length !== constructorArgs.length || inputs.some((input) => input.type !== "address"))
    throw new Error(`Unexpected ${name} constructor signature`);
  const initCode = concatHex([
    artifact.bytecode.object,
    ...constructorArgs.map((arg) => padHex(arg)),
  ]);
  const address = getCreate2Address({ from: deployer, salt, bytecode: initCode });
  const runtime = hexToBytes(artifact.deployedBytecode.object);
  const declarations =
    artifact.ast.nodes
      .find((node) => node.name === name)
      ?.nodes?.filter((node) => node.mutability === "immutable") ?? [];
  for (const [id, refs] of Object.entries(artifact.deployedBytecode.immutableReferences ?? {})) {
    const declaration = declarations.find((node) => String(node.id) === id)?.name;
    const binding =
      declaration === "ORIGINAL" || declaration === "SIZED_ORIGINAL"
        ? address
        : declaration && immutables[declaration];
    const value = typeof binding === "function" ? binding(address) : binding;
    if (!value) throw new Error(`Unknown ${name} immutable declaration ${id}`);
    for (const { start, length } of refs) {
      if (
        (length !== 20 && length !== 32) ||
        start < 0 ||
        start + length > runtime.length ||
        runtime.slice(start, start + length).some((byte) => byte !== 0)
      )
        throw new Error(`Invalid ${name} immutable reference`);
      runtime.set(hexToBytes(padHex(value, { size: length })), start);
    }
  }
  return {
    address,
    codeHash: keccak256(bytesToHex(runtime)),
    deploymentData: concatHex([salt, initCode]),
  };
}

// Guarded wallet quotes may request the new V4 helper on demand.
const specs = sized
  ? ([
      [
        "sized_wallet_amount_flow_executor",
        "SizedWalletAmountFlowExecutor",
        "sized AmountFlow interpreter",
      ],
    ] as const)
  : ([
      ["guarded_amount_flow_executor", "AmountFlowExecutor", "AmountFlow interpreter"],
      ["callback_swap_borrower", "CallbackSwapBorrower", "swap callback contract"],
      ["guarded_uniswap_v4_unlock_borrower", "UniswapV4UnlockBorrower", "Uniswap v4 unlock helper"],
    ] as const);
const sharedContracts = specs.map(([key, name, label]) => {
  const source = sized ? "AmountFlowExecutor.sol" : `${name}.sol`;
  const spec = deployment(source, name, manifestHex(deployments, `${key}_salt`));
  verifyDeployment(key, spec);
  return { ...spec, label };
});
const [interpreterSpec] = sharedContracts;
if (!interpreterSpec) throw new Error("AmountFlow interpreter artifact is missing");
const interpreter = getAddress(interpreterSpec.address);
const factoryKey = sized
  ? "sized_wallet_amount_flow_factory"
  : "guarded_wallet_amount_flow_factory";
const factorySalt = manifestHex(deployments, `${factoryKey}_salt`);
const factory = {
  interpreter: interpreter.toLowerCase(),
  deployer,
  deployerCodeHash,
  ...deployment("WalletAmountFlow.sol", "WalletAmountFlowFactory", factorySalt, [interpreter], {
    interpreter,
    // The factory constructor makes one CREATE, at its initial nonce of 1.
    implementation: (address) => getContractAddress({ from: address, nonce: 1n }),
  }),
};

verifyDeployment(factoryKey, factory);

const filepath = fileURLToPath(
  new URL(
    sized
      ? "../packages/api/src/flashprofits-sized-factory.generated.ts"
      : "../packages/api/src/flashprofits-guarded-factory.generated.ts",
    import.meta.url
  )
);
let delegation = "";
if (guarded) {
  const salt = manifestHex(deployments, "flash_account_salt");
  const account = deployment("FlashAccount.sol", "FlashAccount", salt);
  verifyDeployment("flash_account", account);

  // The predicted address can be recorded before the new implementation goes live.
  const activeKey = /^deployed_flash_account\s*=/m.test(deployments)
    ? "deployed_flash_account"
    : "flash_account";
  const activeAddress = manifestHex(deployments, activeKey);
  const activeHash = manifestHex(deployments, `${activeKey}_runtime_code_hash`);
  const prediction = {
    address: account.address.toLowerCase(),
    salt,
    codeHash: account.codeHash,
  };
  delegation = `export const flashAccount = "${activeAddress}";
export const flashAccountHash = "${activeHash}";
export const flashAccountDeployment = ${JSON.stringify(prediction, null, 2)} as const;
`;
}
const source = `// Generated from Flashprofits ${revision} by scripts/generate-flashprofits-wallet-factory.ts.
${delegation}export const walletFactory = ${JSON.stringify(factory, null, 2)} as const;
export const sharedContracts = ${JSON.stringify(sharedContracts, null, 2)} as const;
`;
writeFileSync(filepath, await format(source, { ...(await resolveConfig(filepath)), filepath }));
