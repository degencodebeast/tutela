"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { connect, describeFailure, reasonOf, sentence } from "@/lib/flows";
import { providerOrNull } from "../WalletConnection";

/**
 * The Your loan front door when the address is not known. A wallet that is already connected goes straight to
 * /loan/<its address> (a replace, so Back does not return here); so does one that connects here. The page never guesses an address. This is the only place
 * on /loan that reads the wallet: swap `useConnectedAccount` and `connectAccount` when the connection changes.
 */
function useConnectedAccount(onAccount: (account: string) => void) {
  const latest = useRef(onAccount);
  latest.current = onAccount;
  useEffect(() => {
    const p = providerOrNull();
    if (!p) return;
    p.request({ method: "eth_accounts" })
      .then((accounts) => {
        const first = Array.isArray(accounts) ? accounts[0] : undefined;
        if (typeof first === "string") latest.current(first);
      })
      .catch(() => undefined);
  }, []);
}

async function connectAccount(): Promise<string> {
  const p = providerOrNull();
  if (!p) throw new Error("No wallet found in this browser. Install a wallet that works with Base, then reload.");
  return (await connect(p)).account;
}

export function LoanEntry() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setHydrated(true), []);
  useConnectedAccount((account) => router.replace(`/loan/${account}`));

  async function onConnect() {
    setError(null);
    try {
      router.replace(`/loan/${await connectAccount()}`);
    } catch (err) {
      setError(
        err instanceof Error && err.message.startsWith("No wallet found")
          ? err.message
          : describeFailure(err).kind === "rejected"
            ? "You rejected the connection in your wallet. Nothing changed."
            : `Could not connect: ${sentence(reasonOf(err))}`,
      );
    }
  }

  return (
    <section className="t-panel t-msg t-msg-stack" aria-label="Connect to see your loan" data-hydrated={hydrated}>
      <div>
        <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Connect your wallet to see your loan</h1>
        <p style={{ margin: 0 }}>The page opens the loan of the wallet you connect. You can also check a loan without a wallet.</p>
      </div>
      <div className="t-msg-actions">
        <button type="button" className="t-cta-btn" onClick={onConnect}>
          Connect wallet
        </button>
        <Link className="t-link-btn" href="/health">
          Check a loan without a wallet
        </Link>
      </div>
      {error ? (
        <p role="alert" className="t-note">
          {error}
        </p>
      ) : null}
    </section>
  );
}
