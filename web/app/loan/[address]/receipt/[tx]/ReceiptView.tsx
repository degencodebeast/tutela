import Link from "next/link";
import { basescanTxUrl, receiptRows } from "@/lib/receiptView";
import type { HistoryState, Receipt } from "@/lib/loanApi";
import { ReceiptLooking } from "../../ReceiptLooking";
import { healthFactorText } from "@/lib/healthFactorText";

export function isTxHash(v: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(v);
}

export function findReceipt(receipts: Receipt[], tx: string): Receipt | null {
  return receipts.find((r) => r.txHash.toLowerCase() === tx.toLowerCase()) ?? null;
}

export function BackLink({ address }: { address: string }) {
  return (
    <Link href={`/loan/${address}`} className="t-back" data-testid="back-to-loan">
      Back to your loan
    </Link>
  );
}

/** One protect receipt in the design's receipt card. Data from a copy of Base always carries its label. */
export function ReceiptView({ address, receipt, mode }: { address: string; receipt: Receipt; mode: string }) {
  const link = basescanTxUrl(mode, receipt.txHash);
  return (
    <>
      <BackLink address={address} />
      <article aria-label="Protect receipt" className="t-rcard">
        <div className="t-rcard-head">
          <strong>Protect receipt</strong>
          {mode !== "mainnet" ? <span className="t-rcard-tag">replay on a copy of Base</span> : null}
        </div>
        <div className="t-rcard-body">
          <div className="t-rcard-hf">
            <div className="before">
              <span>Health factor before</span>
              <span className="n">{healthFactorText(receipt.healthFactorBefore)}</span>
            </div>
            <div className="after">
              <span>Health factor after</span>
              <span className="n">{healthFactorText(receipt.healthFactor)}</span>
            </div>
          </div>
          <dl className="t-rcard-fields">
            {receiptRows(receipt).map((row) => (
              <div key={row.label} data-testid="receipt-field">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          {link !== null ? (
            <a href={link} target="_blank" rel="noreferrer" className="t-back" data-testid="receipt-basescan">
              View transaction on Basescan
            </a>
          ) : (
            <small className="t-note" data-testid="receipt-no-basescan">
              This test transaction ran on a copy of Base, not real money. It has no Basescan page.
            </small>
          )}
        </div>
      </article>
    </>
  );
}

/** An unknown transaction is looked for again for 60 s (ReceiptLooking) before the page says none was found: a new receipt is seconds away from the page. */
export function ReceiptNotFound({ address, history }: { address: string; history: HistoryState }) {
  return (
    <>
      <BackLink address={address} />
      <section className="t-panel t-msg" role="status">
        <ReceiptLooking history={history} />
      </section>
    </>
  );
}
