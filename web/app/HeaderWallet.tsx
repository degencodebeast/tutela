"use client";

import { useEffect, useRef, useState } from "react";
import { shortAddress } from "@/lib/shortAddress";
import { SITE_CHAIN_ID } from "@/lib/siteChain";
import { ConnectWallet } from "./ConnectWallet";
import { useMenu } from "./useMenu";
import { useSiteWallet } from "./useSiteWallet";

/**
 * The wallet at the right of the header, on every page that has the header: "Connect wallet", or the short address, which opens a menu
 * with Copy address, Change wallet, Switch to Base (on another network only, which the header names) and Disconnect. While the wallet
 * is checked it holds a placeholder of the button's width, never "Connect wallet". A disconnect ends the
 * connection on this site only: a transaction already sent keeps its lock and its notice on the loan page, and the page keeps looking for
 * its result. `connectedOnly`: a page with nothing to do with a wallet (the 404) shows the chip of a connected wallet, and no button.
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
      // A page that shows the chip only when connected (the 404) has no button in its place: the page's heading takes focus.
      const heading = document.querySelector<HTMLElement>("main h1");
      if (connect.current) connect.current.focus();
      else if (heading) {
        if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        heading.focus();
      }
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

  function onChange() {
    m.setOpen(false);
    setSaid("");
    void store?.change();
  }

  function onSwitch() {
    m.setOpen(false);
    chip.current?.focus();
    void store?.switchChain(SITE_CHAIN_ID);
  }

  const account = snap.account;
  const wrong = account !== null && snap.chainId !== null && snap.chainId !== SITE_CHAIN_ID;
  return (
    <div className="t-head-wallet" data-testid="header-wallet" data-ready={snap.ready} data-wrong={wrong}>
      {!snap.ready ? (
        connectedOnly ? null : (
          <span className="t-wallet-wait" data-testid="wallet-wait" aria-hidden="true" />
        )
      ) : account === null && connectedOnly ? null : account === null ? (
        <ConnectWallet className="t-connect" buttonRef={connect} picker />
      ) : (
        <div className="t-menu-box" ref={m.box}>
          <button
            type="button"
            className="t-chip"
            ref={chip}
            data-testid="wallet-chip"
            title={account}
            aria-label={`Connected wallet ${shortAddress(account)}${wrong ? ", on the wrong network" : ""}`}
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
              <button type="button" role="menuitem" tabIndex={-1} onClick={onChange}>
                Change wallet
              </button>
              {wrong ? (
                <button type="button" role="menuitem" tabIndex={-1} onClick={onSwitch}>
                  Switch to Base
                </button>
              ) : null}
              <button type="button" role="menuitem" tabIndex={-1} onClick={onDisconnect}>
                Disconnect
              </button>
            </div>
          ) : null}
          {snap.error && !snap.connecting ? (
            <p role="alert" className="t-menu-error">
              {snap.error}
            </p>
          ) : null}
        </div>
      )}
      {wrong ? (
        <span className="t-net-bad" data-testid="wrong-network-badge" title="Wrong network">
          <span className="t-net-text">Wrong network</span>
        </span>
      ) : null}
      <span className="t-sr" role="status" data-testid="wallet-said">
        {said}
      </span>
    </div>
  );
}
