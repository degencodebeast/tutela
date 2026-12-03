import { basescanTxUrl, receiptRows } from "@/lib/receiptView";
import type { Receipt } from "@/lib/loanApi";

/** One protect receipt: the sentence the page has always shown, every field of the event, and the Basescan link on the real chain. */
function ReceiptCard({ receipt, mode }: { receipt: Receipt; mode: string }) {
  const link = basescanTxUrl(mode, receipt.txHash);
  return (
    <li data-testid="receipt" className="t-tile" style={{ overflowWrap: "anywhere" }}>
      <span>
        Receipt: protect by {receipt.caller}, health factor after {receipt.healthFactor}, block {receipt.blockNumber}, transaction{" "}
        <code>{receipt.txHash}</code>
      </span>
      {link !== null ? (
        <a href={link} target="_blank" rel="noreferrer" data-testid="receipt-basescan">
          View this transaction on Basescan
        </a>
      ) : (
        <small data-testid="receipt-no-basescan">This is a replay on a copy of Base. The transaction has no Basescan page.</small>
      )}
      <dl className="t-receipt-fields">
        {receiptRows(receipt).map((row) => (
          <div key={row.label} data-testid="receipt-field">
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

export function Receipts({ receipts, mode }: { receipts: Receipt[]; mode: string }) {
  return (
    <section className="t-section" aria-label="Receipts">
      <h2>Receipts</h2>
      {receipts.length === 0 ? (
        <p className="t-note">No receipts yet.</p>
      ) : (
        <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 12 }}>
          {receipts.map((r) => (
            <ReceiptCard key={r.txHash} receipt={r} mode={mode} />
          ))}
        </ul>
      )}
    </section>
  );
}
