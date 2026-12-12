import { basescanTxUrl } from "@/lib/receiptView";
import { shortAddress } from "@/lib/shortAddress";

/** The line under a done message: the sent transaction's short hash and, on the real chain, the Basescan link. On a copy of Base it says what a rescue receipt says there. */
export function TxLine({ hash, mode }: { hash: string; mode: string }) {
  const link = basescanTxUrl(mode, hash);
  return (
    <p className="t-note" data-testid="tx-line">
      <span className="mono" title={hash}>
        {shortAddress(hash)}
      </span>{" "}
      {link !== null ? (
        <a href={link} target="_blank" rel="noreferrer" data-testid="tx-basescan">
          View on Basescan
        </a>
      ) : (
        <small data-testid="tx-no-basescan">This was a test on a copy of Base. No real money moved, so Basescan doesn&apos;t have it.</small>
      )}
    </p>
  );
}
