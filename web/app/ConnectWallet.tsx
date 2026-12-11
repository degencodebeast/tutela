"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { NOT_SET_UP_TEXT, type FoundWallet } from "@/lib/walletStore";
import { useMenu } from "./useMenu";
import { useSiteWallet } from "./useSiteWallet";

/**
 * "Connect wallet" for the site's one connection: Privy's window on a live build. On a test build: the one wallet's prompt, or a short
 * list by name and icon when there are several; the header's button (`picker`) holds that list for every page. It shows the error of its
 * own attempt only, so two of these on a page never say the same thing twice. With no connection set up it says so in place of the button.
 */
export function ConnectWallet({ className, buttonRef, picker = false }: { className: string; buttonRef?: RefObject<HTMLButtonElement | null>; picker?: boolean }) {
  const { snap, store } = useSiteWallet();
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const m = useMenu(button);
  const [mine, setMine] = useState(false);
  const { setOpen } = m;
  // The header's button opens its list when any part of the page asked for the connect step.
  useEffect(() => {
    if (!picker || !snap.picking) return;
    store?.picked();
    setMine(true);
    setOpen(true);
  }, [picker, snap.picking, store, setOpen]);

  async function use(w: FoundWallet) {
    setOpen(false);
    setMine(true);
    await store?.connect(w);
  }

  function onClick() {
    if (!store) return;
    if (m.open) return setOpen(false);
    setMine(true);
    store.requestConnect();
  }

  if (!snap.setup) {
    return (
      <span className="t-connect-off" data-testid="wallet-not-set-up">
        {NOT_SET_UP_TEXT}
      </span>
    );
  }
  const several = snap.wallets.length > 1;
  return (
    <div className="t-menu-box" ref={m.box}>
      <button
        type="button"
        className={className}
        ref={button}
        disabled={snap.connecting}
        aria-haspopup={several ? "menu" : undefined}
        aria-expanded={several ? m.open : undefined}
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
      {mine && snap.error ? (
        <p role="alert" className="t-menu-error">
          {snap.error}
        </p>
      ) : null}
    </div>
  );
}
