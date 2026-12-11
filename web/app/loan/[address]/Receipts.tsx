import Link from "next/link";
import { amountText, basescanTxUrl, receiptRows } from "@/lib/receiptView";
import type { HistoryState, Receipt } from "@/lib/loanApi";
import { healthFactorText, isNoDebt } from "@/lib/healthFactorText";

/** One protect receipt: the sentence the page has always shown, every field of the event, and the Basescan link on the real chain. */
function ReceiptCard({ receipt, mode, address }: { receipt: Receipt; mode: string; address: string }) {
  const link = basescanTxUrl(mode, receipt.txHash);
  return (
    <li data-testid="receipt" className="t-rec" style={{ overflowWrap: "anywhere" }}>
      <div className="t-rec-row">
        <strong>{`Block ${receipt.blockNumber}`}</strong>
        <span>
          {`Sold ${amountText(receipt.stockSold, receipt.stockDecimals, 6)} ${receipt.stockSymbol} and repaid ${amountText(receipt.repay, 6, 6)} USDC. ${
            isNoDebt(receipt.healthFactor) ? "Your loan is fully repaid." : `Your health factor went from ${healthFactorText(receipt.healthFactorBefore)} to ${receipt.healthFactor}.`
          }`}
        </span>
        <Link href={`/loan/${address}/receipt/${receipt.txHash}`} data-testid="receipt-open">
          Open receipt
        </Link>
      </div>
      <details>
        <summary>Details</summary>
        <p>
          Rescue receipt, run by {receipt.caller}, {`health factor after ${healthFactorText(receipt.healthFactor)}`}, block {receipt.blockNumber}, transaction <code>{receipt.txHash}</code>
        </p>
        {link !== null ? (
          <a href={link} target="_blank" rel="noreferrer" data-testid="receipt-basescan">
            View this transaction on Basescan
          </a>
        ) : (
          <small data-testid="receipt-no-basescan">This was a test on a copy of Base. No real money moved, so Basescan doesn't have it.</small>
        )}
        <dl className="t-receipt-fields">
          {receiptRows(receipt).map((row) => (
            <div key={row.label} data-testid="receipt-field">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  );
}

/** The note while the server is still reading past activity. It is the only thing the page says then: never "No receipts found". */
export function HistoryReading({ what, address }: { what: string; address: string }) {
  return (
    <p className="t-note" role="status" data-testid="history-reading">
      {what} <Link href={`/loan/${address}`}>Check again</Link>
    </p>
  );
}

export function Receipts({ receipts, history, mode, address }: { receipts: Receipt[]; history: HistoryState; mode: string; address: string }) {
  const reading = history === "reading";
  return (
    <section className="t-section" aria-label="Rescues">
      <h2>Rescues</h2>
      {receipts.length === 0 ? (
        reading ? (
          <HistoryReading what="We're loading this loan's history. Rescues will show here." address={address} />
        ) : (
          <p className="t-note">No rescues yet.</p>
        )
      ) : (
        <>
          <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 12 }}>
            {receipts.map((r) => (
              <ReceiptCard key={r.txHash} receipt={r} mode={mode} address={address} />
            ))}
          </ul>
          {reading ? <HistoryReading what="We're still loading. More may appear." address={address} /> : null}
        </>
      )}
    </section>
  );
}
