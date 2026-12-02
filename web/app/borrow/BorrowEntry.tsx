"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { connect, describeFailure, reasonOf, sentence } from "@/lib/flows";
import { providerOrNull } from "../WalletConnection";

/**
 * The borrow screen's front door: a plain connect prompt and no form. A wallet that is already connected goes
 * straight to /borrow/<its address>; so does one that connects here.
 */
export function BorrowEntry() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setHydrated(true);
    const p = providerOrNull();
    if (!p) return;
    p.request({ method: "eth_accounts" })
      .then((accounts) => {
        const first = Array.isArray(accounts) ? accounts[0] : undefined;
        if (typeof first === "string") router.push(`/borrow/${first}`);
      })
      .catch(() => undefined);
  }, [router]);

  async function onConnect() {
    const p = providerOrNull();
    setError(null);
    if (!p) return setError("No wallet found in this browser. Install a wallet that works with Base, then reload.");
    try {
      const { account } = await connect(p);
      router.push(`/borrow/${account}`);
    } catch (err) {
      setError(describeFailure(err).kind === "rejected" ? "You rejected the connection in your wallet. Nothing changed." : `Could not connect: ${sentence(reasonOf(err))}`);
    }
  }

  return (
    <section className="t-panel t-msg" aria-label="Connect to borrow" data-hydrated={hydrated}>
      <p>Connect your wallet to borrow. The page opens your own borrow screen.</p>
      <button type="button" className="t-cta-btn" onClick={onConnect}>
        Connect wallet
      </button>
      {error ? (
        <p role="alert" className="t-note">
          {error}
        </p>
      ) : null}
    </section>
  );
}
