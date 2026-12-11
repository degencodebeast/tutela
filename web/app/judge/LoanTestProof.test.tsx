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
  it("shows the heading and six rows, each linked to Basescan, with no label", async () => {
    const out = await html(<LoanTestProof view={loanTestProofView()} />);
    expect(out).toMatch(/<h2[^>]*>A real rescue on Base<\/h2>/);
    expect(out).not.toContain("Loan test proof");
    expect(out).not.toContain("tv-tag");
    expect(out.match(/<a href="https:\/\/basescan\.org\/tx\/0x[0-9a-fA-F]{64}" aria-label="[^"]+: see it on Basescan">See it on Basescan<\/a>/g)?.length).toBe(6);
    expect(out).toContain('aria-label="Set off the rescue: see it on Basescan"');
    expect(out.match(/<dt>/g)?.length).toBe(6);
    expect(out).not.toContain("Basescan: not yet");
    expect(out).not.toContain("our test");
    expect(out.match(/href="https:\/\/basescan\.org\/tx\/0x[0-9a-fA-F]{64}"/g)?.length).toBe(6);
    for (const step of ["Buy", "Deposit", "Borrow", "Guard on", "Set off the rescue", "Rescue"]) expect(out).toContain(step);
    expect(out).toContain("We tested Tutela with our own loan of 1.27 USDC. We borrowed a little more on Aave to set off the rescue, and Tutela repaid the loan about 3 seconds later. Check every step on Basescan.");
    expect(out).not.toContain("small");
    expect(out).not.toContain("traction");
    expect(out).not.toContain("supplies");
  });
  it("links a filled row to Basescan and drops its not yet", async () => {
    const empty = proofFile.rows.map((r) => ({ ...r, tx: null }));
    const view = loanTestProofView({ ...proofFile, rows: empty.map((r, i) => (i === 3 ? { ...r, tx: goodTx } : r)) });
    const out = await html(<LoanTestProof view={view} />);
    expect(out).toContain(`href="https://basescan.org/tx/${goodTx}"`);
    expect(out.match(/Basescan: not yet/g)?.length).toBe(5);
  });
  it("keeps its own style file small and wraps long hashes", () => {
    expect(css).toContain("overflow-wrap: anywhere");
    expect(css).toContain("focus-visible");
  });
  it("says the guard row and the rescue row in plain words", async () => {
    const out = await html(<LoanTestProof view={loanTestProofView()} />);
    expect(out).toContain("We turned on the guard: trigger 1.35, target 1.40.");
    expect(out).toContain("Tutela sold some NVDAc and repaid the full loan.");
    expect(out).not.toContain("The builder");
    expect(out).not.toContain("sets the Rule and the Guard limit");
    expect(out).not.toMatch(/<(td|th|strong)[^>]*>Protect</);
  });
});
