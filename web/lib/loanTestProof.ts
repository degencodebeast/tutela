import proofFile from "../../docs/loan-test-proof.json";

export type ProofFile = { label: string; rows: { id: string; step: string; shows: string; tx: string | null }[] };
export type ProofRow = { id: string; step: string; shows: string; link: { hash: string; href: string } | null };
export type LoanTestProofView = { label: string; rows: ProofRow[] };

const HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * The loan test proof (docs/loan-test-proof.json) as rows for the Verify page and the README. A row has a link only when its `tx` is a
 * well-formed hash that no other row uses; any other value stops the build, so a dead or invented link never shows.
 */
export function loanTestProofView(file: ProofFile = proofFile): LoanTestProofView {
  const seen = new Set<string>();
  const rows = file.rows.map((r) => {
    if (r.tx === null) return { id: r.id, step: r.step, shows: r.shows, link: null };
    if (!HASH.test(r.tx)) throw new Error(`loan test proof row ${r.id}: not a transaction hash`);
    const key = r.tx.toLowerCase();
    if (seen.has(key)) throw new Error(`loan test proof: a hash is used twice (${r.id})`);
    seen.add(key);
    return { id: r.id, step: r.step, shows: r.shows, link: { hash: r.tx, href: `https://basescan.org/tx/${r.tx}` } };
  });
  return { label: file.label, rows };
}

/** One README table row as written: step, what it shows, the Basescan link or "not yet", and the label. */
export function readmeRowCells(row: ProofRow, label = proofFile.label): string[] {
  return [row.step, row.shows, row.link === null ? "not yet" : `[${row.link.hash}](${row.link.href})`, label];
}
