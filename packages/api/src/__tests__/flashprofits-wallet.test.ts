import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  getCreate2Address,
  hexToBytes,
  keccak256,
  toFunctionSelector,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { flashprofitsRouteSetups, flashprofitsWallet } from "../flashprofits-wallet.js";
import {
  flashAccount,
  flashAccountDeployment,
  flashAccountHash,
  sharedContracts as guardedContracts,
  walletFactory as guardedFactory,
} from "../flashprofits-guarded-factory.generated.js";
import {
  sharedContracts as sizedContracts,
  walletFactory as sizedFactory,
} from "../flashprofits-sized-factory.generated.js";
import { sharedContracts, walletFactory } from "../flashprofits-wallet-factory.generated.js";

const wallet = "0x1111111111111111111111111111111111111111";
const deployerCode =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const interpreterCode = "0x01";
const factoryCodeFixture = "0x03";
const interpreter = sharedContracts.find(
  (contract) => contract.address.toLowerCase() === walletFactory.interpreter
);
const callback = sharedContracts.find((contract) => contract.label === "swap callback contract");
if (!interpreter || !callback) throw new Error("Missing generated Flashprofits contracts");
const flashAccountCode = "0x07";
const callbackCode = "0x04";
const sizedInterpreterCode = "0x05";
const sizedFactoryCode = "0x06";
const [sizedInterpreter] = sizedContracts;

vi.mock("viem", async (original) => {
  const viem = await original<typeof import("viem")>();
  return {
    ...viem,
    keccak256: (bytes: Hex | Uint8Array) => {
      if (bytes === flashAccountCode) return flashAccountHash;
      if (bytes === interpreterCode) return interpreter.codeHash;
      if (bytes === callbackCode) return callback.codeHash;
      if (bytes === factoryCodeFixture) return walletFactory.codeHash;
      if (bytes === sizedInterpreterCode) return sizedInterpreter.codeHash;
      if (bytes === sizedFactoryCode) return sizedFactory.codeHash;
      return viem.keccak256(bytes);
    },
  };
});

function fixture(
  factoryCode?: Hex,
  deployer: Hex = deployerCode,
  interpreter = true,
  delegatedTo?: Address
) {
  return {
    getCode: vi.fn(async ({ address }: { address: string }) => {
      if (delegatedTo && address === wallet) return `0xef0100${delegatedTo.slice(2)}`;
      if (address === flashAccount) return flashAccountCode;
      if (address.toLowerCase() === walletFactory.interpreter)
        return interpreter ? interpreterCode : undefined;
      if (address === walletFactory.address) return factoryCode;
      if (address === walletFactory.deployer) return deployer;
      return undefined;
    }),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "interpreter" ? walletFactory.interpreter : wallet
    ),
  } as unknown as PublicClient;
}

afterEach(() => vi.unstubAllEnvs());

describe("Flashprofits contract setup", () => {
  it.each([guardedFactory, sizedFactory])(
    "binds the seven-byte factory at $address to its interpreter",
    (factory) => {
      const salt = factory.deploymentData.slice(0, 66) as Hex;
      expect(salt).not.toBe(zeroHash);
      expect(factory.deploymentData.slice(-64).toLowerCase()).toBe(
        factory.interpreter.slice(2).padStart(64, "0")
      );
      expect(
        getCreate2Address({
          from: factory.deployer,
          salt,
          bytecode: `0x${factory.deploymentData.slice(66)}`,
        })
      ).toBe(factory.address);
      expect(
        hexToBytes(factory.address).filter((byte) => byte === 0).length
      ).toBeGreaterThanOrEqual(7);
    }
  );

  it("continues to bind wallets delegated to the recorded live FlashAccount", async () => {
    const client = fixture(undefined, deployerCode, true, flashAccount);
    await expect(flashprofitsWallet(client, wallet)).resolves.toEqual({
      kind: "delegation",
      account: wallet,
    });
  });

  it("records the pending FlashAccount deployment without using it for wallet delegation", async () => {
    expect(hexToBytes(flashAccountDeployment.salt)).toHaveLength(32);
    expect(
      hexToBytes(flashAccountDeployment.address).filter((byte) => byte === 0).length
    ).toBeGreaterThanOrEqual(7);
    const client = fixture(undefined, deployerCode, true, flashAccountDeployment.address);
    await expect(flashprofitsWallet(client, wallet)).resolves.toMatchObject({ kind: "setup" });
    expect(client.getCode).not.toHaveBeenCalledWith({ address: flashAccountDeployment.address });
  });

  it("offers the interpreter before the factory on an empty deployment", async () => {
    expect(await flashprofitsWallet(fixture(undefined, deployerCode, false), wallet)).toEqual({
      kind: "setup",
      action: {
        to: walletFactory.deployer,
        data: interpreter.deploymentData,
        contract: {
          kind: "shared",
          address: interpreter.address,
          label: interpreter.label,
          code_hash: interpreter.codeHash,
          deployer_code_hash: walletFactory.deployerCodeHash,
        },
      },
    });
  });

  it("offers the canonical CREATE2 deployment when the factory is empty", async () => {
    const setup = await flashprofitsWallet(fixture(), wallet);
    expect(setup).toMatchObject({
      kind: "setup",
      action: {
        to: walletFactory.deployer,
        data: walletFactory.deploymentData,
        contract: {
          kind: "shared",
          address: walletFactory.address,
          code_hash: walletFactory.codeHash,
        },
      },
    });
    const salt = walletFactory.deploymentData.slice(0, 66) as Hex;
    expect(salt).toBe(zeroHash);
    expect(
      getCreate2Address({
        from: walletFactory.deployer,
        salt,
        bytecode: `0x${walletFactory.deploymentData.slice(66)}`,
      })
    ).toBe(walletFactory.address);
  });

  it.each([
    ["Unexpected code", fixture("0x02")],
    ["deployer could not be verified", fixture(undefined, "0x02")],
  ] as const)("blocks setup when it finds %s", async (reason, client) => {
    await expect(flashprofitsWallet(client, wallet)).rejects.toThrow(reason);
  });

  it("does not deploy a missing factory configured by override", async () => {
    vi.stubEnv("FLASHPROFITS_WALLET_FACTORY", wallet);
    vi.stubEnv("FLASHPROFITS_WALLET_FACTORY_CODE_HASH", keccak256("0x02"));
    await expect(flashprofitsWallet(fixture(), wallet)).rejects.toThrow(
      "factory has no deployed code"
    );
  });

  it("offers the per-wallet executor setup after factory deployment", async () => {
    expect(await flashprofitsWallet(fixture(factoryCodeFixture), wallet)).toMatchObject({
      kind: "setup",
      action: {
        to: walletFactory.address,
        data: toFunctionSelector("create()"),
        contract: { kind: "executor", address: wallet, interpreter: walletFactory.interpreter },
      },
    });
  });

  it("plans the missing interpreter, factory, and per-wallet executor in order", async () => {
    const client = fixture(undefined, deployerCode, false);
    const executor = "0x9999999999999999999999999999999999999999";
    const simulateBlocks = vi.fn(async () => [
      {
        calls: [
          { status: "success", data: "0x" },
          { status: "success", data: "0x" },
          { status: "success", data: encodeAbiParameters([{ type: "address" }], [executor]) },
        ],
      },
    ]);
    Object.assign(client, { simulateBlocks });
    const binding = await flashprofitsWallet(client, wallet);
    expect(simulateBlocks).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        blocks: [
          {
            calls: [
              { from: wallet, to: walletFactory.deployer, data: interpreter.deploymentData },
              { from: wallet, to: walletFactory.deployer, data: walletFactory.deploymentData },
              { from: wallet, to: walletFactory.address, data: expect.any(String) },
            ],
          },
        ],
      })
    );
    expect(binding).toMatchObject({
      kind: "setup",
      action: { contract: { address: interpreter.address } },
      planned: {
        wallet: { kind: "executor", account: executor },
        steps: [
          { contract: { address: interpreter.address } },
          { contract: { address: walletFactory.address } },
          { contract: { address: executor }, data: toFunctionSelector("create()") },
        ],
      },
    });
  });

  it("binds a sized wallet only after its registered interpreter, factory, and proxy are ready", async () => {
    vi.stubEnv("FLASHPROFITS_SIZED_WALLET", "true");
    const proxy = "0x9999999999999999999999999999999999999999";
    const codes = new Map<string, Hex>([[sizedFactory.deployer, deployerCode]]);
    const client = {
      getCode: vi.fn(async ({ address }: { address: string }) => codes.get(address)),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "interpreter") return sizedFactory.interpreter;
        return functionName === "owner" ? wallet : proxy;
      }),
    } as unknown as PublicClient;

    for (const [address, code, kind] of [
      [sizedInterpreter.address, sizedInterpreterCode, "shared"],
      [sizedFactory.address, sizedFactoryCode, "shared"],
      [proxy, "0x07", "executor"],
    ] as const) {
      const binding = await flashprofitsWallet(client, wallet);
      expect(binding).toMatchObject({ kind: "setup", action: { contract: { address, kind } } });
      expect(binding).not.toHaveProperty("planned");
      codes.set(address, code);
    }

    await expect(flashprofitsWallet(client, wallet)).resolves.toEqual({
      kind: "executor",
      account: proxy,
      interpreter: sizedFactory.interpreter,
    });
    await expect(flashprofitsRouteSetups(client, [sizedInterpreter.address])).resolves.toEqual([]);
    codes.set(sizedInterpreter.address, "0xff");
    await expect(flashprofitsWallet(client, wallet)).rejects.toThrow("Unexpected code");
  });

  it.each(["Uniswap v4 unlock helper", "swap callback contract"])(
    "offers the current %s only when the route requests it",
    async (label) => {
      const helper = guardedContracts.find((contract) => contract.label === label);
      if (!helper) throw new Error(`Missing ${label}`);
      const client = fixture();
      await expect(flashprofitsRouteSetups(client, [])).resolves.toEqual([]);
      expect(client.getCode).not.toHaveBeenCalled();
      await expect(flashprofitsRouteSetups(client, [helper.address])).resolves.toMatchObject([
        { contract: { kind: "shared", address: helper.address }, data: helper.deploymentData },
      ]);
      expect(client.getCode).toHaveBeenCalledTimes(2);
    }
  );

  it("offers only missing, allowlisted contracts reported by the route", async () => {
    expect(
      await flashprofitsRouteSetups(fixture(), [interpreter.address, callback.address])
    ).toMatchObject([
      {
        contract: { kind: "shared", address: callback.address },
        data: callback.deploymentData,
      },
    ]);
    const client = fixture();
    vi.mocked(client.getCode).mockResolvedValue(callbackCode);
    await expect(flashprofitsRouteSetups(client, [callback.address])).resolves.toEqual([]);
    vi.mocked(client.getCode).mockResolvedValue("0xffff");
    await expect(flashprofitsRouteSetups(client, [callback.address])).rejects.toThrow(
      "Unexpected code"
    );
    await expect(flashprofitsRouteSetups(client, [wallet])).rejects.toThrow(
      "Unknown Flashprofits route contract"
    );
  });
});
