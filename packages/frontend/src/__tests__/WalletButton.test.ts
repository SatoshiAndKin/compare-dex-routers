import { fireEvent, render } from "@testing-library/svelte";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { tick } from "svelte";
import { preferencesStore } from "../lib/stores/preferencesStore.svelte.js";
import WalletButton from "../lib/components/WalletButton.svelte";
import { walletStore } from "../lib/stores/walletStore.svelte.js";

// ---------------------------------------------------------------------------
// Reset helpers
// ---------------------------------------------------------------------------

function resetWalletStore(): void {
  walletStore.address = null;
  walletStore.ensProfile = null;
  walletStore.chainId = null;
  walletStore.provider = null;
  walletStore.walletInfo = null;
  walletStore.isConnecting = false;
  walletStore.message = "";
  walletStore.messageIsError = false;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("WalletButton", () => {
  beforeEach(() => {
    localStorage.clear();
    resetWalletStore();
  });

  // ---------------------------------------------------------------------------
  // Disconnected state
  // ---------------------------------------------------------------------------

  it('shows "Connect Wallet" button when not connected', () => {
    const { getByRole } = render(WalletButton);
    const btn = getByRole("button", { name: /connect wallet/i });
    expect(btn).toBeTruthy();
  });

  it("connect button is enabled when not connecting", () => {
    const { getByRole } = render(WalletButton);
    const btn = getByRole("button", { name: /connect wallet/i });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });

  it('connect button shows "Connecting..." and is disabled when isConnecting=true', () => {
    walletStore.isConnecting = true;
    const { getByText, getByRole } = render(WalletButton);
    expect(getByText("Connecting...")).toBeTruthy();
    const btn = getByRole("button", { name: /connecting/i });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it("calls onConnectClick when connect button clicked", async () => {
    const onConnectClick = vi.fn();
    const { getByRole: getBtn } = render(WalletButton, { props: { onConnectClick } });
    const btn = getBtn("button", { name: /connect wallet/i });
    await fireEvent.click(btn);
    expect(onConnectClick).toHaveBeenCalledTimes(1);
  });

  // ---------------------------------------------------------------------------
  // Connected state
  // ---------------------------------------------------------------------------

  it("links the ENS name and hides the full address when a name resolves", async () => {
    const address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    walletStore.address = address;
    walletStore.chainId = 1;
    const avatar = "https://example.test/avatar.png";
    walletStore.ensProfile = { name: "wallet.eth", avatar };
    walletStore.walletInfo = { uuid: "metamask", name: "MetaMask", icon: "/wallet.svg" };

    const { getByRole, queryByText, container } = render(WalletButton);

    const link = getByRole("link", { name: "wallet.eth" });
    expect(link).toBeVisible();
    expect(link).toHaveAttribute("href", `https://etherscan.io/address/${address}`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(queryByText(address)).toBeNull();
    expect(queryByText("MetaMask")).toBeNull();
    const image = container.querySelector("img")!;
    expect(image).toHaveAttribute("src", avatar);
    await fireEvent.error(image);
    expect(image).not.toBeVisible();
    expect(link).toBeVisible();
  });

  it("uses the wallet chain and its explorer preference, with an Ethereum fallback", async () => {
    const address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    walletStore.address = address;
    walletStore.chainId = 8453;
    walletStore.ensProfile = { name: "wallet.eth", avatar: null };

    const { getByRole } = render(WalletButton);
    const link = getByRole("link", { name: "wallet.eth" });
    expect(link).toHaveAttribute("href", `https://basescan.org/address/${address}`);

    preferencesStore.setExplorerUrl(8453, "https://base.blockscout.com/");
    await tick();
    expect(link).toHaveAttribute("href", `https://base.blockscout.com/address/${address}`);

    walletStore.chainId = 999999;
    await tick();
    expect(link).toHaveAttribute("href", `https://etherscan.io/address/${address}`);
  });

  it("links the full address when the wallet has no ENS name", () => {
    const fullAddress = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    walletStore.address = fullAddress;
    walletStore.chainId = 8453;

    const { getByRole } = render(WalletButton);
    const link = getByRole("link", { name: fullAddress });
    expect(link).toHaveTextContent(fullAddress);
    expect(link).toHaveAttribute("href", `https://basescan.org/address/${fullAddress}`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("shows an × button with a Disconnect tooltip when connected", () => {
    walletStore.address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

    const { getByRole } = render(WalletButton);
    const disconnectButton = getByRole("button", { name: "Disconnect" });
    expect(disconnectButton).toHaveTextContent("×");
    expect(disconnectButton).toHaveAttribute("title", "Disconnect");
  });

  it("does not show Connect Wallet button when connected", () => {
    walletStore.address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

    const { queryByRole } = render(WalletButton);
    // Use exact name match to avoid matching "Disconnect" which has no "Connect Wallet"
    expect(queryByRole("button", { name: "Connect wallet" })).toBeNull();
    expect(queryByRole("button", { name: "Connect Wallet" })).toBeNull();
  });

  it("clicking Disconnect calls walletStore.disconnect", async () => {
    walletStore.address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    const disconnectSpy = vi.spyOn(walletStore, "disconnect");

    const { getByRole: getBtn } = render(WalletButton);
    const btn = getBtn("button", { name: "Disconnect" });
    await fireEvent.click(btn);

    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    disconnectSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // Status message
  // ---------------------------------------------------------------------------

  it("shows message when message is set", () => {
    walletStore.message = "Wallet disconnected";
    const { getByRole } = render(WalletButton);
    const status = getByRole("status");
    expect(status.textContent).toContain("Wallet disconnected");
  });

  it("shows error message with error styling", () => {
    walletStore.message = "Connection failed";
    walletStore.messageIsError = true;
    const { getByRole } = render(WalletButton);
    const status = getByRole("status");
    expect(status.classList.contains("error")).toBe(true);
  });

  it("does not show status element when message is empty", () => {
    walletStore.message = "";
    const { queryByRole } = render(WalletButton);
    expect(queryByRole("status")).toBeNull();
  });
});
