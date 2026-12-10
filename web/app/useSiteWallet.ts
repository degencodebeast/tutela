"use client";

import { useSyncExternalStore } from "react";
import { siteWallet } from "@/lib/siteWallet";
import type { WalletSnapshot } from "@/lib/walletStore";

/** What the server and the first browser render show: nothing known yet, so no control claims a state. */
const UNKNOWN: WalletSnapshot = { wallets: [], chosen: null, account: null, chainId: null, connecting: false, error: null, ready: false, picking: false, setup: true };
const none = () => () => {};

/** The site's one wallet connection, for the header and every flow. `store` is null on the server. */
export function useSiteWallet() {
  const store = typeof window === "undefined" ? null : siteWallet();
  const snap = useSyncExternalStore(store?.subscribe ?? none, store?.getSnapshot ?? (() => UNKNOWN), () => UNKNOWN);
  return { snap, store };
}
