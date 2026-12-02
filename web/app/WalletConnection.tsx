"use client";

import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { connect, describeFailure, reasonOf, sentence, switchChain, type Connection, type Eip1193, type Wallet } from "@/lib/flows";
import type { GuardView } from "@/lib/guardView";

export function providerOrNull(): Eip1193 | null {
  return (window as { ethereum?: Eip1193 }).ethereum ?? null;
}

/**
 * The browser wallet for a loan page: it follows the wallet's account and network, and gives a `wallet` for the
 * flows only when the network is the loan's and the connected account owns the loan. Shared by the loan page and
 * the borrow screen, so both check the same things.
 */
export function useWalletConnection(view: GuardView, suffix: Hex) {
  const [provider, setProvider] = useState<Eip1193 | null>(null);
  const [conn, setConn] = useState<Connection | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  useEffect(() => {
    const p = providerOrNull();
    if (!p) return;
    setProvider(p);
    const events = p as unknown as { on?: (e: string, f: (...a: never[]) => void) => void; removeListener?: (e: string, f: (...a: never[]) => void) => void };
    const reload = () => {
      p.request({ method: "eth_accounts" })
        .then(async (accounts) => {
          if (!Array.isArray(accounts) || accounts.length === 0) return setConn(null);
          setConn(await connect(p));
        })
        .catch(() => setConn(null));
    };
    reload();
    events.on?.("accountsChanged", reload);
    events.on?.("chainChanged", reload);
    return () => {
      events.removeListener?.("accountsChanged", reload);
      events.removeListener?.("chainChanged", reload);
    };
  }, []);

  const onRightNetwork = conn !== null && conn.chainId === view.chainId;
  const isOwner = conn !== null && conn.account.toLowerCase() === view.address.toLowerCase();
  const walletReady = onRightNetwork && isOwner;
  const wallet: Wallet | null = provider && conn && walletReady ? { provider, account: conn.account, view, suffix } : null;

  async function onConnect() {
    const p = providerOrNull();
    setConnectError(null);
    if (!p) return setConnectError("No wallet found in this browser. Install a wallet that works with Base, then reload.");
    try {
      setProvider(p);
      setConn(await connect(p));
    } catch (err) {
      setConnectError(describeFailure(err).kind === "rejected" ? "You rejected the connection in your wallet. Nothing changed." : `Could not connect: ${sentence(reasonOf(err))}`);
    }
  }

  async function onSwitch() {
    if (!provider) return;
    try {
      await switchChain(provider, view.chainId);
      setConn(await connect(provider));
    } catch (err) {
      setConnectError(`Could not switch the network: ${sentence(reasonOf(err))}`);
    }
  }

  return { provider, conn, connectError, onConnect, onSwitch, onRightNetwork, isOwner, walletReady, wallet };
}

export type WalletConnection = ReturnType<typeof useWalletConnection>;

/** The wallet line: the connected account, a wrong-owner note, a wrong-network note with its button, or the connect button. */
export function WalletBar({ w, address }: { w: WalletConnection; address: string }) {
  const { conn, isOwner, onRightNetwork, connectError, onConnect, onSwitch } = w;
  return (
    <div className="t-wallet" data-testid="wallet-bar">
      {conn ? (
        <>
          <span>
            Wallet <span className="mono">{conn.account}</span>
          </span>
          {!isOwner ? <span role="status">This wallet is not the owner of this loan. Connect {address} to change it.</span> : null}
        </>
      ) : (
        <button type="button" className="t-key" onClick={onConnect}>
          Connect wallet
        </button>
      )}
      {conn && !onRightNetwork ? (
        <>
          <span role="alert" data-testid="wrong-network">
            Switch your wallet to Base.
          </span>
          <button type="button" className="t-key" onClick={onSwitch}>
            Switch network
          </button>
        </>
      ) : null}
      {connectError ? <span role="alert">{connectError}</span> : null}
    </div>
  );
}
