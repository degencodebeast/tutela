"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import { DRIVER, privyFailed, privyNeeded, siteWallet } from "@/lib/siteWallet";

// Privy's code is a separate chunk, fetched only when the page needs it, and never rendered on the server.
// If that code fails to load, the page goes on without it and Connect wallet says the window did not open.
const PrivyRoot = dynamic(
  () =>
    import("./PrivyRoot").catch(() => {
      privyFailed();
      return { default: () => null };
    }),
  { ssr: false },
);

/** In the root layout, so the one connection lives across page changes. It adds Privy to the page only once a wallet is needed. */
export function WalletRoot() {
  const needed = useSyncExternalStore(privyNeeded.subscribe, privyNeeded.get, () => false);
  const store = typeof window === "undefined" ? null : siteWallet();
  if (DRIVER.kind !== "privy" || !needed || !store) return null;
  return <PrivyRoot appId={DRIVER.appId} store={store} />;
}
