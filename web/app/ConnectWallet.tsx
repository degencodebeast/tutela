"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { FoundWallet } from "@/lib/walletStore";
import { useMenu } from "./useMenu";
import { useSiteWallet } from "./useSiteWallet";

export const NO_WALLET_TEXT = "No wallet found in this browser. Install a wallet that works with Base, then reload.";

/**
 * "Connect wallet" for the site's one connection. With one wallet in the browser it opens that wallet's prompt; with several it first
 * lists them by name and icon. It shows the error of its own attempt only, so two of these on a page never say the same thing twice.
 */
export function ConnectWallet({ className, buttonRef, picker = false }: { className: string; buttonRef?: RefObject<HTMLButtonElement | null>; picker?: boolean }) {
  const { snap, store } = useSiteWallet();
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const m = useMenu(button);
  const [mine, setMine] = useState(false);
  const [none, setNone] = useState(false);
  // The site's picker (the header's button) opens its list when another page part asked for the connect step.
  useEffect(() => {
    if (!picker || !snap.picking) return;
    store?.picked();
    setMine(true);
    m.setOpen(true);
  }, [picker, snap.picking, store, m]);

  async function use(w: FoundWallet) {
    m.setOpen(false);
    setMine(true);
    await store?.connect(w);
  }

  function onClick() {
    if (!store) return;
    setNone(false);
    store.refresh();
    const list = store.getSnapshot().wallets;
    if (list.length === 0) return setNone(true);
    if (list.length === 1) return void use(list[0]!);
    m.setOpen(!m.open);
  }

  const error = none ? NO_WALLET_TEXT : mine ? snap.error : null;
  return (
    <div className="t-menu-box" ref={m.box}>
      <button
        type="button"
        className={className}
        ref={button}
        disabled={snap.connecting}
        aria-haspopup={snap.wallets.length > 1 ? "menu" : undefined}
        aria-expanded={snap.wallets.length > 1 ? m.open : undefined}
        onClick={onClick}
      >
        {snap.connecting && mine ? "Connecting" : "Connect wallet"}
      </button>
      {m.open ? (
        <div className="t-menu" role="menu" aria-label="Choose a wallet" ref={m.menu} onKeyDown={m.onKeyDown} data-testid="wallet-list">
          {snap.wallets.map((w) => (
            <button key={w.info.uuid} type="button" role="menuitem" tabIndex={-1} onClick={() => use(w)}>
              {w.info.icon ? <img src={w.info.icon} alt="" width={24} height={24} /> : <span className="t-menu-noicon" aria-hidden="true" />}
              {w.info.name}
            </button>
          ))}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="t-menu-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
