"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { STOCK_SYMBOLS } from "@/lib/staticPages";
import { ConnectWallet } from "../ConnectWallet";
import { Plate } from "../Plate";
import { useSiteWallet } from "../useSiteWallet";

/**
 * The borrow screen's front door: a plate with the costs, a connect button and a link to the health page, and no form. When the site's
 * wallet is connected it goes to /borrow/<its address>.
 */
export function BorrowEntry({ feePercent, tipPercent }: { feePercent: string; tipPercent: string }) {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const { snap } = useSiteWallet();
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (snap.account) router.push(`/borrow/${snap.account}`);
  }, [router, snap.account]);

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
          <ConnectWallet className="t-primary" />
          <Link className="t-second" href="/health">
            Check a loan without a wallet
          </Link>
        </div>
      </div>
    </Plate>
  );
}
