"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { STOCK_SYMBOLS } from "@/lib/staticPages";
import { ConnectWallet } from "../ConnectWallet";
import { useSiteWallet } from "../useSiteWallet";
import { WalletChecking } from "../WalletChecking";
import { Opening, useWalletJump } from "../WalletJump";
import { Plate } from "../Plate";

/**
 * The borrow screen's front door. With the site's connection (a wallet the user chose here, the one the header shows) it goes straight to
 * /borrow/<that wallet>, with a replace. With none: a plate with the costs, Connect wallet and a link to the health page, and no form.
 */
export function BorrowEntry({ feePercent, tipPercent }: { feePercent: string; tipPercent: string }) {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const { snap } = useSiteWallet();
  const account = snap.ready ? snap.account : null;
  const late = useWalletJump(account, (a) => `/borrow/${a}`);
  // While the wallet is checked: one neutral state, never the page for no wallet.
  if (!snap.ready) return <WalletChecking />;
  // Connected here: the jump is on its way. Never the intro plate in between.
  if (account !== null) return <Opening testId="borrow-opening" text="Opening the borrow page" href={`/borrow/${account}`} link="Open the borrow page" late={late} />;

  return (
    <Plate label="Borrow USDC against your stock" hydrated={hydrated}>
      <div className="t-entry">
        <div className="t-entry-main">
          <h1 className="t-h1">Borrow USDC against your stock.</h1>
          <p className="t-lead">Deposit stock tokens, then borrow USDC against them. This site won't let a borrow take your health factor below 1.40.</p>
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
            <li>Aave&apos;s borrow rate: connect to see it</li>
          </ul>
          <span className="label">Only if the guard steps in</span>
          <ul className="t-ul">
            <li>{`Tutela fee: ${feePercent}% of the amount repaid`}</li>
            <li>{`Tip to whoever runs the rescue: up to ${tipPercent}% of the amount repaid`}</li>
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
