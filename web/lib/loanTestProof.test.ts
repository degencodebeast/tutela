import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import proofFile from "../../docs/loan-test-proof.json";
import { loanTestProofView, readmeRowCells, type ProofRow } from "./loanTestProof";
import { tableAfter } from "./readmeTable";

const repo = path.join(import.meta.dirname, "..", "..");
const readme = readFileSync(path.join(repo, "README.md"), "utf8");
const goodTx = "0x" + "ab".repeat(32);

describe("loan test proof data", () => {
  it("holds six rows in order, each labelled builder test", () => {
    const view = loanTestProofView();
    expect(view.rows.map((r) => r.id)).toEqual(["buy", "deposit", "borrow", "guard-on", "set-off", "rescue"]);
    expect(view.label).toBe("builder test");
    expect(new Set(view.rows.map((r) => r.step)).size).toBe(6);
  });
  it("links every row to its recorded Base transaction", () => {
    for (const r of loanTestProofView().rows) expect(r.link?.href).toBe(`https://basescan.org/tx/${r.link?.hash}`);
    expect(proofFile.rows.every((r) => r.tx !== null)).toBe(true);
  });
  it("links a well-formed transaction hash to Basescan, and nothing else", () => {
    const empty = proofFile.rows.map((r) => ({ ...r, tx: null }));
    const filled = loanTestProofView({ ...proofFile, rows: empty.map((r, i) => (i === 2 ? { ...r, tx: goodTx } : r)) });
    expect(filled.rows.map((r) => r.link)).toEqual([null, null, { hash: goodTx, href: `https://basescan.org/tx/${goodTx}` }, null, null, null]);
  });
  it("refuses a malformed hash instead of showing a dead link", () => {
    const bad = (tx: string) => () => loanTestProofView({ ...proofFile, rows: proofFile.rows.map((r, i) => (i === 0 ? { ...r, tx } : r)) });
    for (const tx of ["0x123", "not a hash", goodTx.slice(0, -1) + "g", goodTx + "00"]) expect(bad(tx)).toThrow(/hash/);
  });
  it("refuses the same hash on two rows", () => {
    const dup = { ...proofFile, rows: proofFile.rows.map((r, i) => (i < 2 ? { ...r, tx: goodTx } : r)) };
    expect(() => loanTestProofView(dup)).toThrow(/twice/);
  });
});

describe("README loan test proof table", () => {
  it("equals the data file, row by row", () => {
    const table = tableAfter(readme, "### Loan test proof");
    expect(table.header).toEqual(["Step", "What it shows", "Basescan", "Label"]);
    expect(table.rows).toEqual(loanTestProofView().rows.map((r) => readmeRowCells(r)));
  });
  it("writes the same cells the data file gives once a hash is filled", () => {
    const row: ProofRow = { id: "rescue", step: "Rescue", shows: "x", link: { hash: goodTx, href: `https://basescan.org/tx/${goodTx}` } };
    expect(readmeRowCells(row)).toEqual(["Rescue", "x", `[${goodTx}](https://basescan.org/tx/${goodTx})`, "builder test"]);
    expect(readmeRowCells({ ...row, link: null })[2]).toBe("not yet");
  });
});
