"use client";

import { shortAddress } from "@/lib/shortAddress";
import { SITE_CHAIN_ID } from "@/lib/siteChain";
import { ConnectWallet } from "./ConnectWallet";
import { useSiteWallet } from "./useSiteWallet";

/**
 * The wallet part of a front door (/borrow, /loan). With no wallet: Connect wallet. With one: who is connected, the button that goes on
 * (`go`, with its label), Change wallet and Disconnect. It never goes on by itself: a wallet may share an account that the user did not
 * mean to use here. It follows an account change in the wallet at once.
 */
export function EntryWallet({ goLabel, go, connectClass }: { goLabel: string; go: (account: string) => void; connectClass: string }) {
  const { snap, store } = useSiteWallet();
  const account = snap.account;
  if (!snap.ready || account === null) return <ConnectWallet className={connectClass} />;
  const wrong = snap.chainId !== null && snap.chainId !== SITE_CHAIN_ID;
  return (
    <div className="t-entry-wallet" data-testid="entry-wallet">
      <p className="t-lead">
        Connected: <span className="mono" title={account}>{shortAddress(account)}</span>
        {wrong ? " (on another network: switch it to Base)" : null}
      </p>
      <div className="t-btns">
        <button type="button" className="t-primary" onClick={() => go(account)}>
          {goLabel}
        </button>
        <button type="button" className="t-second" disabled={snap.connecting} onClick={() => void store?.change()}>
          Change wallet
        </button>
        <button type="button" className="t-second" onClick={() => void store?.disconnect()}>
          Disconnect
        </button>
      </div>
      {snap.error ? (
        <p role="alert" className="t-note">
          {snap.error}
        </p>
      ) : null}
    </div>
  );
}
