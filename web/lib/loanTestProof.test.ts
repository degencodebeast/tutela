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
  it("holds six rows in order, with no label", () => {
    const view = loanTestProofView();
    expect(view.rows.map((r) => r.id)).toEqual(["buy", "deposit", "borrow", "guard-on", "set-off", "rescue"]);
    expect(view).not.toHaveProperty("label");
    expect(proofFile).not.toHaveProperty("label");
    expect(new Set(view.rows.map((r) => r.step)).size).toBe(6);
  });
  it("says each step in plain words", () => {
    expect(loanTestProofView().rows.map((r) => r.shows)).toEqual(["We bought Nvidia stock tokens (NVDAc) with USDC.", "We deposited them on Aave.", "We borrowed 1.15 USDC.", "We turned on the guard: trigger 1.35, target 1.40.", "We borrowed 0.12 USDC more, straight from Aave, to go below the trigger.", "Tutela sold some NVDAc and repaid the full loan."]);
  });
  it("keeps the six recorded hashes", () => {
    expect(proofFile.rows.map((r) => r.tx)).toEqual(["0x6642d3eae72f786b8ab87a792a9b9cbd97f53e3d1e6f45dbd363e442e6f7c861", "0x68ab9513de2d1773020427f9dbf263b8b25f816f139fa3df6b4d3bd55081cc57", "0x6505186f8e0089508e55e9b48abb215bd214fbd1ad9c6623a3e5d54e84c7f50b", "0x15986cfb022c152dd807287f7d05e5dd34198040e65716f04d4f329d7b6ebb7e", "0xd97a24809287122c8c2bf4837fa394a4cd44fedcddc9811f630f585481c6fcd4", "0x2b2569640d4e19a126fb6cf0843a0ebae4bbdda736f9e92f43962abfcfea529b"]);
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
  it("opens with the same words as the Verify page, and no our test label", () => {
    const at = readme.indexOf("### A real rescue on Base");
    expect(at).toBeGreaterThan(0);
    const section = readme.slice(at, readme.indexOf("\n### ", at + 5));
    expect(section).toContain("We tested Tutela with our own loan of 1.27 USDC. We borrowed a little more on Aave to set off the rescue, and Tutela repaid the loan about 3 seconds later. Check every step on Basescan.");
    expect(section).not.toContain("our test");
  });
  it("equals the data file, row by row", () => {
    const table = tableAfter(readme, "### A real rescue on Base");
    expect(table.header).toEqual(["Step", "What it shows", "Basescan"]);
    expect(table.rows).toEqual(loanTestProofView().rows.map((r) => readmeRowCells(r)));
  });
  it("writes the same cells the data file gives once a hash is filled", () => {
    const row: ProofRow = { id: "rescue", step: "Rescue", shows: "x", link: { hash: goodTx, href: `https://basescan.org/tx/${goodTx}` } };
    expect(readmeRowCells(row)).toEqual(["Rescue", "x", `[See it on Basescan](https://basescan.org/tx/${goodTx})`]);
    expect(readmeRowCells({ ...row, link: null })[2]).toBe("not yet");
  });
});
