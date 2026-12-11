import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LoanTestProof } from "./LoanTestProof";
import proofFile from "../../../docs/loan-test-proof.json";
import { loanTestProofView } from "@/lib/loanTestProof";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const goodTx = "0x" + "cd".repeat(32);
const css = readFileSync(new URL("./loanProof.css", import.meta.url), "utf8");

describe("LoanTestProof", () => {
  it("shows the heading and four rows, each not yet and labelled builder test, with no link", async () => {
    const out = await html(<LoanTestProof view={loanTestProofView()} />);
    expect(out).toContain("Loan test proof");
    expect(out.match(/<dt>/g)?.length).toBe(4);
    expect(out.match(/Basescan: not yet/g)?.length).toBe(4);
    expect(out.match(/builder test/g)?.length).toBeGreaterThanOrEqual(4);
    expect(out).not.toContain("basescan.org");
    for (const step of ["Buy", "Deposit and borrow", "Guard on", "Rescue"]) expect(out).toContain(step);
    expect(out).toContain("These rows are the builder&#x27;s own test, not users.");
    expect(out).not.toContain("traction");
    expect(out).not.toContain("supplies");
  });
  it("links a filled row to Basescan and drops its not yet", async () => {
    const view = loanTestProofView({ ...proofFile, rows: proofFile.rows.map((r, i) => (i === 3 ? { ...r, tx: goodTx } : r)) });
    const out = await html(<LoanTestProof view={view} />);
    expect(out).toContain(`href="https://basescan.org/tx/${goodTx}"`);
    expect(out.match(/Basescan: not yet/g)?.length).toBe(3);
  });
  it("keeps its own style file small and wraps long hashes", () => {
    expect(css).toContain("overflow-wrap: anywhere");
    expect(css).toContain("focus-visible");
  });
  it("says the guard row and the rescue row in plain words", async () => {
    const out = await html(<LoanTestProof view={loanTestProofView()} />);
    expect(out).toContain("The builder turns on the guard, so Tutela can repay some or all of the loan if it falls under the trigger.");
    expect(out).not.toContain("sets the Rule and the Guard limit");
    expect(out).not.toMatch(/<(td|th|strong)[^>]*>Protect</);
  });
});
