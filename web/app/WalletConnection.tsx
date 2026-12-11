"use client";

import type { Hex } from "viem";
import type { Connection, Eip1193, Wallet } from "@/lib/flows";
import type { GuardView } from "@/lib/guardView";
import { shortAddress } from "@/lib/shortAddress";
import { siteWallet } from "@/lib/siteWallet";
import { ConnectWallet } from "./ConnectWallet";
import { useSiteWallet } from "./useSiteWallet";

/** The wallet to read through (a receipt): the one chosen on this site, also after a disconnect, or the only one found. */
export function providerOrNull(): Eip1193 | null {
  return siteWallet()?.provider() ?? null;
}

/**
 * The site's wallet, seen from a loan page: it gives a `wallet` for the flows only when the network is the loan's and the connected
 * account owns the loan. Shared by the loan page and the borrow screen, so both check the same things. A send keeps its own copy of the
 * wallet, so a disconnect or a wallet change after it never ends that send nor its lock: it only stops the next one.
 */
export function useWalletConnection(view: GuardView, suffix: Hex) {
  const { snap, store } = useSiteWallet();
  const conn: Connection | null = snap.account !== null && snap.chainId !== null ? { account: snap.account, chainId: snap.chainId } : null;
  const provider = conn ? (snap.chosen?.provider ?? null) : null;
  const onRightNetwork = conn !== null && conn.chainId === view.chainId;
  const isOwner = conn !== null && conn.account.toLowerCase() === view.address.toLowerCase();
  const walletReady = onRightNetwork && isOwner;
  const wallet: Wallet | null = provider && conn && walletReady ? { provider, account: conn.account, view, suffix } : null;
  const onSwitch = () => void store?.switchChain(view.chainId);
  /** Opens the site's connect step (the header's wallet list when there are several wallets). */
  const onConnect = () => store?.requestConnect();
  return { provider, conn, connectError: snap.error, onConnect, onSwitch, onRightNetwork, isOwner, walletReady, wallet };
}

export type WalletConnection = ReturnType<typeof useWalletConnection>;

/**
 * The wallet line of a loan page: the connect button, a wrong-owner note, or a wrong-network note with its button. The connected account
 * is in the header. Nothing shows when the wallet can act on this loan.
 */
export function WalletBar({ w, address, compact = false }: { w: WalletConnection; address: string; compact?: boolean }) {
  const { conn, isOwner, onRightNetwork, connectError, onSwitch } = w;
  // A page that shows the connect button and the wrong-network banner itself passes compact: only the notes stay here.
  if (conn !== null && isOwner && (onRightNetwork || compact) && !connectError) return null;
  return (
    <div className="t-wallet" data-testid="wallet-bar">
      {conn ? (
        !isOwner ? (
          <span role="status">{`This isn't the connected wallet's loan. To change it, connect ${shortAddress(address)}.`}</span>
        ) : null
      ) : compact ? null : (
        <ConnectWallet className="t-key" />
      )}
      {conn && !onRightNetwork && !compact ? (
        <>
          <span role="alert" data-testid="wrong-network">
            Switch your wallet to Base.
          </span>
          <button type="button" className="t-key" onClick={onSwitch}>
            Switch network
          </button>
        </>
      ) : null}
      {conn && connectError ? <span role="alert">{connectError}</span> : null}
    </div>
  );
}
