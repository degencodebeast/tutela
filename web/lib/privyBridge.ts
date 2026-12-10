import type { WalletStore } from "./walletStore";

/**
 * Privy's connect window, as the site's store sees it. Privy calls onError only for some ways to close it (its X sends
 * generic_connect_wallet_error), and nothing at all for the backdrop or Escape: so the window's own open state ends the connect step.
 * A close with no wallet is no failure and shows no text. Privy's error codes are never shown to the user.
 */
export function privyEvents(store: WalletStore) {
  let open = false;
  return {
    /** useModalStatus().isOpen, on every change. */
    modal(isOpen: boolean) {
      const closed = open && !isOpen;
      open = isOpen;
      if (closed && store.getSnapshot().connecting) store.failed(null);
    },
    /** useConnectWallet's onError. */
    error(code: unknown) {
      const c = String(code);
      if (c.includes("exited") || c === "generic_connect_wallet_error") return store.failed(null);
      store.failed(new Error("The wallet did not connect. Try again"));
    },
  };
}
