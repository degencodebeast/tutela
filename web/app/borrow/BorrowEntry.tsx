"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { connect, describeFailure, reasonOf, sentence } from "@/lib/flows";
import { STOCK_SYMBOLS } from "@/lib/staticPages";
import { Plate } from "../Plate";
import { providerOrNull } from "../WalletConnection";

/**
 * The borrow screen's front door: a plate with the costs, a connect button and a link to the health page, and no form. A wallet that is already connected goes
 * straight to /borrow/<its address>; so does one that connects here.
 */
export function BorrowEntry({ feePercent, tipPercent }: { feePercent: string; tipPercent: string }) {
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
    <Plate label="Borrow USDC against your stock" hydrated={hydrated}>
      <div className="t-entry">
        <div className="t-entry-main">
          <h1 className="t-h1">Borrow USDC against your stock.</h1>
          <p className="t-lead">Deposit stock tokens into your Aave loan, then borrow USDC against them. This page will not let your health factor go under 1.40.</p>
          <div className="t-stocks">
            <span className="label">Stocks you can deposit</span>
            <ul className="t-labels" aria-label="Stock tokens">
              {STOCK_SYMBOLS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        </div>
        <div className="t-well t-costs t-entry-costs">
          <span className="label">Costs</span>
          <ul className="t-ul">
            <li>Aave borrow rate: shown after you connect.</li>
            <li>Tutela fee: {feePercent}% of each repay.</li>
            <li>Tip to whoever runs a protect: up to {tipPercent}% of each repay.</li>
          </ul>
        </div>
        <div className="t-btns t-entry-btns">
          <button type="button" className="t-primary" onClick={onConnect}>
            Connect wallet
          </button>
          <Link className="t-second" href="/health">
            Check a loan without a wallet
          </Link>
        </div>
      </div>
      {error ? (
        <p role="alert" className="t-note">
          {error}
        </p>
      ) : null}
    </Plate>
  );
}
