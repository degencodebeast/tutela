"use client";

import { useEffect, useRef, useState } from "react";
import { shortAddress } from "@/lib/shortAddress";
import { ConnectWallet } from "./ConnectWallet";
import { useMenu } from "./useMenu";
import { useSiteWallet } from "./useSiteWallet";

/**
 * The wallet at the right of the header, on every page that has the header: "Connect wallet", or the short address, which opens a menu
 * with Copy address and Disconnect. A disconnect ends the connection on this site only: a transaction already sent keeps its lock and its
 * notice on the loan page, and the page keeps looking for its result. `connectedOnly`: a page with nothing to do with a wallet (the 404)
 * shows the chip of a connected wallet, and no button.
 */
export function HeaderWallet({ connectedOnly = false }: { connectedOnly?: boolean }) {
  const { snap, store } = useSiteWallet();
  const chip = useRef<HTMLButtonElement>(null);
  const connect = useRef<HTMLButtonElement>(null);
  const m = useMenu(chip);
  const [said, setSaid] = useState("");
  // After a disconnect the chip is gone: focus goes to the button that took its place.
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (refocus && snap.account === null) {
      connect.current?.focus();
      setRefocus(false);
    }
  }, [refocus, snap.account]);

  async function onCopy(account: string) {
    m.setOpen(false);
    chip.current?.focus();
    try {
      await navigator.clipboard.writeText(account);
      setSaid("Address copied.");
    } catch {
      setSaid(`Could not copy. Your address is ${account}.`);
    }
  }

  async function onDisconnect() {
    m.setOpen(false);
    setSaid("Wallet disconnected.");
    setRefocus(true);
    await store?.disconnect();
  }

  const account = snap.account;
  return (
    <div className="t-head-wallet" data-testid="header-wallet" data-ready={snap.ready}>
      {!snap.ready || (account === null && connectedOnly) ? null : account === null ? (
        <ConnectWallet className="t-connect" buttonRef={connect} picker />
      ) : (
        <div className="t-menu-box" ref={m.box}>
          <button
            type="button"
            className="t-chip"
            ref={chip}
            data-testid="wallet-chip"
            title={account}
            aria-label={`Connected wallet ${shortAddress(account)}`}
            aria-haspopup="menu"
            aria-expanded={m.open}
            onClick={() => {
              setSaid("");
              m.setOpen(!m.open);
            }}
          >
            {shortAddress(account)}
          </button>
          {m.open ? (
            <div className="t-menu" role="menu" aria-label="Wallet" ref={m.menu} onKeyDown={m.onKeyDown}>
              <button type="button" role="menuitem" tabIndex={-1} onClick={() => onCopy(account)}>
                Copy address
              </button>
              <button type="button" role="menuitem" tabIndex={-1} onClick={onDisconnect}>
                Disconnect
              </button>
            </div>
          ) : null}
        </div>
      )}
      <span className="t-sr" role="status" data-testid="wallet-said">
        {said}
      </span>
    </div>
  );
}
