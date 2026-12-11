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
/** How long the jump to the wallet's loan may take before the page offers a plain link to it. */
export const JUMP_LIMIT_MS = 8_000;

/** The neutral state while the page goes to the connected wallet's loan. After the limit a plain link: a slow jump never traps. */
export function OpeningLoan({ account, late }: { account: string; late: boolean }) {
  return (
    <section className="t-panel t-msg" data-testid="loan-opening" aria-busy={!late}>
      <p role="status" style={{ margin: 0 }}>
        Opening your loan
      </p>
      {late ? (
        <p style={{ margin: "8px 0 0" }}>
          This is taking longer than usual. <a href={`/loan/${account}`}>Open your loan</a>
        </p>
      ) : null}
    </section>
  );
}

export function LoanEntry() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const { snap } = useSiteWallet();
  const account = snap.ready ? snap.account : null;
  const went = useRef<string | null>(null);
  const [late, setLate] = useState(false);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    setLate(false);
    if (account === null) return;
    const limit = setTimeout(() => setLate(true), JUMP_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [account]);
  useEffect(() => {
    if (account === null || went.current === account) return;
    went.current = account;
    router.replace(`/loan/${account}`);
  }, [account, router]);

  // While the wallet is checked: one neutral state, never the connect step (it would flash before the jump).
  if (!snap.ready) return <WalletChecking />;
  // Connected here: the jump is on its way. Never the connect step in between.
  if (account !== null) return <OpeningLoan account={account} late={late} />;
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
