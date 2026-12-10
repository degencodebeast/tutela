"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { EntryWallet } from "../EntryWallet";

/**
 * The Your loan front door when the address is not known. It names the connected wallet and opens /loan/<its address> (a replace, so
 * Back does not return here) only when the user asks: a wallet may share an account the user did not mean, such as a guard owner's. It
 * follows an account change in the wallet at once. The page never guesses an address.
 */
export function LoanEntry() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  return (
    <section className="t-panel t-msg t-msg-stack" aria-label="Connect to see your loan" data-hydrated={hydrated}>
      <div>
        <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Connect your wallet to see your loan</h1>
        <p style={{ margin: 0 }}>The page opens the loan of the wallet you connect. You can also check a loan without a wallet.</p>
      </div>
      <div className="t-msg-actions">
        <EntryWallet connectClass="t-cta-btn" goLabel="Open the loan of this wallet" go={(account) => router.replace(`/loan/${account}`)} />
        <Link className="t-link-btn" href="/health">
          Check a loan without a wallet
        </Link>
      </div>
    </section>
  );
}
