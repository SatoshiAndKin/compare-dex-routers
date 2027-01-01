import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  getCreate2Address,
  slice,
  zeroHash,
  keccak256,
  toFunctionSelector,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  bindFlashprofitsWallet,
  flashprofitsRouteSetups,
  flashprofitsWallet,
  parseWalletContracts,
  refreshWalletContracts,
} from "../flashprofits-wallet.js";

const registry = parseWalletContracts(
  JSON.parse(
    readFileSync(
      new URL("../../../../e2e/wallet-amount-flow/wallet-contracts.json", import.meta.url),
      "utf8"
    )
  )
);
const { flashAccount, flashAccountHash, sharedContracts, walletFactory } = registry;
const [current, previous] = registry.flashAccounts;
if (!current || !previous || !flashAccount || !flashAccountHash)
  throw new Error("Missing FlashAccount versions");
const historical = previous;
const deployer = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const wallet = "0x1111111111111111111111111111111111111111";
const deployerCode =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const interpreterCode = "0x01";
const factoryCodeFixture = "0x03";
const interpreter = sharedContracts.find(
  (contract) => contract.address.toLowerCase() === walletFactory.interpreter.toLowerCase()
);
const callback = sharedContracts.find((contract) => contract.label === "swap callback contract");
if (!interpreter || !callback) throw new Error("Missing generated Flashprofits contracts");
const flashAccountCode = "0x07";
const legacyCode = "0x08";
const callbackCode = "0x04";

vi.mock("viem", async (original) => {
  const viem = await original<typeof import("viem")>();
  return {
    ...viem,
    keccak256: (bytes: Hex | Uint8Array) => {
      if (bytes === legacyCode) return historical.codeHash;
      if (bytes === flashAccountCode) return flashAccountHash;
      if (bytes === interpreterCode) return interpreter.codeHash;
      if (bytes === callbackCode) return callback.codeHash;
      if (bytes === factoryCodeFixture) return walletFactory.codeHash;
      return viem.keccak256(bytes);
    },
  };
});

function fixture(
  factoryCode?: Hex,
  deployedCode: Hex = deployerCode,
  interpreter = true,
  delegatedTo?: Address
) {
  return {
    getCode: vi.fn(async ({ address }: { address: string }) => {
      if (delegatedTo && address === wallet) return `0xef0100${delegatedTo.slice(2)}`;
      if (address === historical.address) return legacyCode;
      if (address === flashAccount) return flashAccountCode;
      if (address.toLowerCase() === walletFactory.interpreter.toLowerCase())
        return interpreter ? interpreterCode : undefined;
      if (address === walletFactory.address) return factoryCode;
      if (address === deployer) return deployedCode;
      return undefined;
    }),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "interpreter" ? walletFactory.interpreter : wallet
    ),
  } as unknown as PublicClient;
}

describe("Flashprofits wallet contracts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reuses a single request for one hour and rejects an expired deployment on failure", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(registry))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const client = fixture(undefined, deployerCode, false);
    const origin = "https://expiry.example";
    const lookup = () => flashprofitsWallet(client, wallet, origin);
    await Promise.all([lookup(), lookup()]);
    vi.advanceTimersByTime(3_599_999);
    await lookup();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await expect(lookup()).rejects.toThrow("wallet contracts");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("replaces the interpreter and factory on refresh and preserves a fresh entry on failure", async () => {
    const deploy = (data: Hex) => ({
      address: getCreate2Address({ from: deployer, salt: zeroHash, bytecode: data }),
      deploymentData: `${zeroHash}${data.slice(2)}`,
    });
    const nextInterpreter = { ...interpreter, ...deploy("0x6000") };
    const nextFactory = {
      ...walletFactory,
      interpreter: nextInterpreter.address,
      ...deploy(encodeAbiParameters([{ type: "address" }], [nextInterpreter.address])),
    };
    const next = { ...registry, walletFactory: nextFactory, sharedContracts: [nextInterpreter] };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(registry))
      .mockResolvedValueOnce(Response.json(next))
      .mockResolvedValueOnce(Response.json({ ...next, walletFactory }));
    vi.stubGlobal("fetch", fetch);
    const client = fixture(undefined, deployerCode, false);
    const origin = "https://flashprofits.example";
    const lookup = () => flashprofitsWallet(client, wallet, origin);
    await expect(lookup()).resolves.toMatchObject({ action: { data: interpreter.deploymentData } });
    await refreshWalletContracts(origin);
    await expect(lookup()).resolves.toMatchObject({
      action: { data: nextInterpreter.deploymentData },
    });
    await expect(refreshWalletContracts(origin)).rejects.toThrow("factory interpreter");
    await expect(lookup()).resolves.toMatchObject({
      action: { data: nextInterpreter.deploymentData },
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(origin + "/api/v3/wallet-contracts");
  });

  it.each([
    { chainId: 10 },
    { flashAccountHash: zeroHash },
    { flashAccounts: [] },
    { flashAccounts: [historical, historical] },
    { flashAccounts: [{ ...registry.flashAccounts[0], deploymentData: "0x00" }] },
    { flashAccounts: [registry.flashAccounts[0], { ...historical, execution: "unknown" }] },
    { sharedContracts: [...sharedContracts, interpreter] },
    { walletFactory: { ...walletFactory, deploymentData: "0x00" } },
    { walletFactory: { ...walletFactory, address: wallet } },
    { walletFactory: { ...walletFactory, interpreter: callback.address } },
  ])("rejects inconsistent wallet contract data", (override) => {
    expect(() => parseWalletContracts({ ...registry, ...override })).toThrow();
  });
});

describe("Flashprofits contract setup", () => {
  it("binds the factory to its interpreter using its deployment payload", () => {
    expect(walletFactory.deploymentData.slice(-64).toLowerCase()).toBe(
      walletFactory.interpreter.slice(2).toLowerCase().padStart(64, "0")
    );
    expect(
      getCreate2Address({
        from: deployer,
        salt: slice(walletFactory.deploymentData, 0, 32),
        bytecode: slice(walletFactory.deploymentData, 32),
      })
    ).toBe(walletFactory.address);
  });

  it("binds wallets delegated to the verified FlashAccount v2 implementation", async () => {
    const client = fixture(undefined, deployerCode, true, flashAccount);
    await expect(bindFlashprofitsWallet(client, wallet, registry)).resolves.toEqual({
      kind: "delegation",
      execution: "guarded",
      account: wallet,
      interpreter: walletFactory.interpreter,
      sharedContracts,
    });
  });

  it("uses the historical FlashAccount v0 delegation directly", async () => {
    const client = fixture(undefined, deployerCode, true, historical.address);
    await expect(bindFlashprofitsWallet(client, wallet, registry)).resolves.toMatchObject({
      kind: "delegation",
      account: wallet,
      execution: "legacy",
    });
    expect(client.getCode).not.toHaveBeenCalledWith({ address: walletFactory.address });
  });

  it.each([flashAccount, historical.address])(
    "uses the YoLo proxy for a wallet delegated to %s",
    async (delegatedTo) => {
      const client = fixture(factoryCodeFixture, deployerCode, true, delegatedTo);
      const executor = "0x9999999999999999999999999999999999999999";
      vi.mocked(client.readContract)
        .mockResolvedValueOnce(walletFactory.interpreter)
        .mockResolvedValueOnce(executor);
      const contracts = parseWalletContracts({
        chainId: 1,
        sharedContracts,
        walletFactory: { ...walletFactory, execution: "yolo" },
      });

      await expect(bindFlashprofitsWallet(client, wallet, contracts)).resolves.toMatchObject({
        kind: "setup",
        action: { to: walletFactory.address, contract: { kind: "executor", address: executor } },
      });
      expect(client.readContract).toHaveBeenCalledWith(
        expect.objectContaining({ address: walletFactory.address, functionName: "executorOf" })
      );
      expect(client.getCode).not.toHaveBeenCalledWith({ address: delegatedTo });
    }
  );

  it("recognizes an additional implementation by its execution format", async () => {
    const extra = {
      ...historical,
      version: "1.0.0",
      address: "0x2222222222222222222222222222222222222222" as const,
    };
    const contracts = parseWalletContracts({
      ...registry,
      flashAccounts: [...registry.flashAccounts, extra],
    });
    const client = fixture(undefined, deployerCode, true, extra.address);
    vi.mocked(client.getCode)
      .mockResolvedValueOnce(`0xef0100${extra.address.slice(2)}` as Hex)
      .mockResolvedValueOnce(interpreterCode)
      .mockResolvedValueOnce(legacyCode);
    await expect(bindFlashprofitsWallet(client, wallet, contracts)).resolves.toMatchObject({
      kind: "delegation",
      execution: "legacy",
    });
  });

  it("rejects a recognized delegation with the wrong runtime", async () => {
    const client = fixture(undefined, deployerCode, true, historical.address);
    await expect(
      bindFlashprofitsWallet(client, wallet, {
        ...registry,
        flashAccounts: [current, { ...historical, codeHash: flashAccountHash }],
      })
    ).rejects.toThrow("could not be verified");
  });

  it("rejects unrecognized delegations for direct execution", async () => {
    const client = fixture(
      undefined,
      deployerCode,
      true,
      "0x1d46000000e400ac00b407005d6b00e49e3359d3"
    );
    await expect(bindFlashprofitsWallet(client, wallet, registry)).resolves.toMatchObject({
      kind: "setup",
    });
    expect(client.getCode).not.toHaveBeenCalledWith({ address: flashAccount });
  });

  it("offers the current interpreter first", async () => {
    expect(
      await bindFlashprofitsWallet(fixture(undefined, deployerCode, false), wallet, registry)
    ).toEqual({
      kind: "setup",
      action: {
        to: deployer,
        data: interpreter.deploymentData,
        contract: {
          kind: "shared",
          address: interpreter.address,
          label: interpreter.label,
          code_hash: interpreter.codeHash,
          deployer_code_hash: keccak256(deployerCode),
        },
      },
    });
  });

  it("offers the canonical CREATE2 deployment when the factory is empty", async () => {
    const setup = await bindFlashprofitsWallet(fixture(), wallet, registry);
    expect(setup).toMatchObject({
      kind: "setup",
      action: {
        to: deployer,
        data: walletFactory.deploymentData,
        contract: {
          kind: "shared",
          address: walletFactory.address,
          code_hash: walletFactory.codeHash,
        },
      },
    });
    const salt = walletFactory.deploymentData.slice(0, 66) as Hex;
    expect(
      getCreate2Address({
        from: deployer,
        salt,
        bytecode: `0x${walletFactory.deploymentData.slice(66)}`,
      })
    ).toBe(walletFactory.address);
  });

  it.each([
    ["Unexpected code", fixture("0x02")],
    ["deployer could not be verified", fixture(undefined, "0x02")],
  ] as const)("blocks setup when it finds %s", async (reason, client) => {
    await expect(bindFlashprofitsWallet(client, wallet, registry)).rejects.toThrow(reason);
  });

  it("offers the per-wallet executor setup after factory deployment", async () => {
    expect(
      await bindFlashprofitsWallet(fixture(factoryCodeFixture), wallet, registry)
    ).toMatchObject({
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
    const binding = await bindFlashprofitsWallet(client, wallet, registry);
    expect(simulateBlocks).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        blocks: [
          {
            calls: [
              { from: wallet, to: deployer, data: interpreter.deploymentData },
              { from: wallet, to: deployer, data: walletFactory.deploymentData },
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

  it("checks the owner and shared interpreter before binding a proxy", async () => {
    const proxy = "0x9999999999999999999999999999999999999999";
    const codes = new Map<string, Hex>([[deployer, deployerCode]]);
    const client = {
      getCode: vi.fn(async ({ address }: { address: string }) => codes.get(address)),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "interpreter") return walletFactory.interpreter;
        return functionName === "owner" ? wallet : proxy;
      }),
    } as unknown as PublicClient;

    for (const [address, code, kind] of [
      [interpreter.address, interpreterCode, "shared"],
      [walletFactory.address, factoryCodeFixture, "shared"],
      [proxy, "0x07", "executor"],
    ] as const) {
      const binding = await bindFlashprofitsWallet(client, wallet, registry);
      expect(binding).toMatchObject({ kind: "setup", action: { contract: { address, kind } } });
      codes.set(address, code);
    }

    await expect(bindFlashprofitsWallet(client, wallet, registry)).resolves.toEqual({
      kind: "executor",
      account: proxy,
      interpreter: walletFactory.interpreter,
      sharedContracts,
    });
    await expect(
      flashprofitsRouteSetups(client, [interpreter.address], sharedContracts)
    ).resolves.toEqual([]);
    vi.mocked(client.readContract).mockImplementation(async ({ functionName }) => {
      if (functionName === "interpreter") return walletFactory.interpreter;
      return proxy;
    });
    await expect(bindFlashprofitsWallet(client, wallet, registry)).rejects.toThrow(
      "could not be verified"
    );
    codes.set(interpreter.address, "0xff");
    await expect(bindFlashprofitsWallet(client, wallet, registry)).rejects.toThrow(
      "Unexpected code"
    );
  });

  it.each(["Uniswap v4 unlock helper", "swap callback contract"])(
    "offers the current %s only when the route requests it",
    async (label) => {
      const helper = sharedContracts.find((contract) => contract.label === label);
      if (!helper) throw new Error(`Missing ${label}`);
      const client = fixture();
      await expect(flashprofitsRouteSetups(client, [], sharedContracts)).resolves.toEqual([]);
      expect(client.getCode).not.toHaveBeenCalled();
      await expect(
        flashprofitsRouteSetups(client, [helper.address], sharedContracts)
      ).resolves.toMatchObject([
        { contract: { kind: "shared", address: helper.address }, data: helper.deploymentData },
      ]);
      expect(client.getCode).toHaveBeenCalledTimes(2);
    }
  );

  it("offers only missing, allowlisted contracts reported by the route", async () => {
    expect(
      await flashprofitsRouteSetups(
        fixture(),
        [interpreter.address, callback.address],
        sharedContracts
      )
    ).toMatchObject([
      {
        contract: { kind: "shared", address: callback.address },
        data: callback.deploymentData,
      },
    ]);
    const client = fixture();
    vi.mocked(client.getCode).mockResolvedValue(callbackCode);
    await expect(
      flashprofitsRouteSetups(client, [callback.address], sharedContracts)
    ).resolves.toEqual([]);
    vi.mocked(client.getCode).mockResolvedValue("0xffff");
    await expect(
      flashprofitsRouteSetups(client, [callback.address], sharedContracts)
    ).rejects.toThrow("Unexpected code");
    await expect(flashprofitsRouteSetups(client, [wallet], sharedContracts)).rejects.toThrow(
      "Unknown Flashprofits route contract"
    );
  });
});
