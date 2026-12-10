"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ConnectWallet } from "../ConnectWallet";
import { useSiteWallet } from "../useSiteWallet";
import { WalletChecking } from "../WalletChecking";

/**
 * The Your loan front door when the address is not known. With the site's connection (a wallet the user chose here, the same one the
 * header shows) it goes straight to /loan/<that wallet>, with a replace so Back does not return here. An account the wallet merely
 * allowed before, never chosen on this site, is not a connection: the page shows the connect step. It never guesses an address.
 */
export function LoanEntry() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const { snap } = useSiteWallet();
  const account = snap.ready ? snap.account : null;
  const went = useRef<string | null>(null);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (account === null || went.current === account) return;
    went.current = account;
    router.replace(`/loan/${account}`);
  }, [account, router]);

  // While the wallet is checked: one neutral state, never the connect step (it would flash before the jump).
  if (!snap.ready) return <WalletChecking />;
  return (
    <section className="t-panel t-msg t-msg-stack" aria-label="Connect to see your loan" data-hydrated={hydrated}>
      <div>
        <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Connect your wallet to see your loan</h1>
        <p style={{ margin: 0 }}>The page opens the loan of the wallet you connect. You can also check a loan without a wallet.</p>
      </div>
      <div className="t-msg-actions">
        <ConnectWallet className="t-cta-btn" />
        <Link className="t-link-btn" href="/health">
          Check a loan without a wallet
        </Link>
      </div>
    </section>
  );
}
