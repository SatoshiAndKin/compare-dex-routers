import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  concatHex,
  getCreate2Address,
  keccak256,
  zeroHash,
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
      new URL("../../../../e2e/wallet-amount-flow/yolo-wallet-contracts.json", import.meta.url),
      "utf8"
    )
  )
);
const { sharedContracts, walletFactory } = registry;
const wallet = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const deployer = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const deployerCode =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const clone = concatHex([
  "0x363d3d373d3d3d363d73",
  walletFactory.implementation,
  "0x5af43d82803e903d91602b57fd5bf3",
  wallet,
]);
const account = getCreate2Address({
  from: walletFactory.address,
  salt: zeroHash,
  bytecode: concatHex(["0x6100413d81600a3d39f3", clone]),
});
const interpreter = sharedContracts.find(({ address }) => address === walletFactory.interpreter);
const callback = sharedContracts.find(({ label }) => label === "swap callback contract");
if (!interpreter || !callback) throw new Error("Missing YOLO prerequisites");

vi.mock("viem", async (load) => {
  const viem = await load<typeof import("viem")>();
  return {
    ...viem,
    keccak256: (code: Hex | Uint8Array) => {
      if (code === "0x01") return interpreter.codeHash;
      if (code === "0x02") return walletFactory.codeHash;
      if (code === "0x04") return walletFactory.implementationCodeHash;
      if (code === "0x05") return callback.codeHash;
      return viem.keccak256(code);
    },
  };
});

function fixture(deployed = true) {
  const codes = new Map<Address, Hex>([[deployer, deployerCode]]);
  if (deployed) {
    codes.set(walletFactory.interpreter, "0x01");
    codes.set(walletFactory.address, "0x02");
    codes.set(walletFactory.implementation, "0x04");
    codes.set(account, clone);
  }
  const returns = {
    owner: wallet,
    executorOf: account,
    interpreter: walletFactory.interpreter,
    implementation: walletFactory.implementation,
  };
  const client = {
    getCode: vi.fn(async ({ address }: { address: Address }) => codes.get(address)),
    readContract: vi.fn(
      async ({ functionName }: { functionName: keyof typeof returns }) => returns[functionName]
    ),
  } as unknown as PublicClient;
  return { codes, returns, client };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("YOLO registry", () => {
  it.each([
    { execution: "yolo" },
    { implementation: other },
    { interpreter: other },
    { codeHash: zeroHash },
    { deploymentData: "0x00" },
  ])("rejects a registry with %o", (change) => {
    expect(() =>
      parseWalletContracts({ ...registry, walletFactory: { ...walletFactory, ...change } })
    ).toThrow();
  });

  it("shares concurrent downloads and preserves the valid registry when refresh fails", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(registry))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const origin = "https://yolo-registry.example";
    const { client } = fixture();
    const lookup = () => flashprofitsWallet(client, wallet, origin);
    await Promise.all([lookup(), lookup()]);
    await expect(refreshWalletContracts(origin)).rejects.toThrow();
    await expect(lookup()).resolves.toMatchObject({ kind: "executor", account });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("plans interpreter, factory and canonical account creation in order", async () => {
    const { client } = fixture(false);
    await expect(bindFlashprofitsWallet(client, wallet, registry)).resolves.toMatchObject({
      kind: "setup",
      planned: {
        wallet: { account },
        steps: [
          { contract: { address: walletFactory.interpreter } },
          { contract: { address: walletFactory.address } },
          { contract: { address: account, code_hash: keccak256(clone) } },
        ],
      },
    });
    expect(client.readContract).not.toHaveBeenCalled();
  });

  it("binds a canonical clone without inspecting historical wallet delegation", async () => {
    const { client, codes } = fixture();
    codes.set(wallet, concatHex(["0xef0100", other]));
    await expect(bindFlashprofitsWallet(client, wallet, registry)).resolves.toMatchObject({
      kind: "executor",
      account,
    });
    expect(client.getCode).not.toHaveBeenCalledWith({ address: wallet });
  });

  it("checks actual wallet clone code and owner", async () => {
    const { client, codes, returns } = fixture();
    codes.set(account, "0x12");
    await expect(bindFlashprofitsWallet(client, wallet, registry)).rejects.toThrow(
      "could not be verified"
    );
    codes.set(account, clone);
    returns.owner = other;
    await expect(bindFlashprofitsWallet(client, wallet, registry)).rejects.toThrow(
      "could not be verified"
    );
  });

  it.each([walletFactory.implementation])("checks the child runtime at %s", async (address) => {
    const { client, codes } = fixture();
    codes.set(address, "0x99");
    await expect(bindFlashprofitsWallet(client, wallet, registry)).rejects.toThrow("children");
  });

  it("offers only missing allowlisted route prerequisites", async () => {
    const { client } = fixture();
    await expect(flashprofitsRouteSetups(client, [], sharedContracts)).resolves.toEqual([]);
    expect(client.getCode).not.toHaveBeenCalled();
    await expect(
      flashprofitsRouteSetups(client, [callback.address, callback.address], sharedContracts)
    ).resolves.toMatchObject([{ contract: { kind: "shared", address: callback.address } }]);
    await expect(flashprofitsRouteSetups(client, [other], sharedContracts)).rejects.toThrow(
      "Unknown"
    );
  });
});
