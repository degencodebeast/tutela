import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LoanView } from "@/lib/loanApi";
import { ProtectLine } from "./ProtectLine";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const revert = { kind: "wouldRevert" as const, reason: "RuleOff()" };

describe("ProtectLine", () => {
  it("with no debt says so in plain words and shows no raw revert", async () => {
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", receipts: [], protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain('data-testid="no-debt"');
    expect(out).toContain("No debt. Your stock is still supplied: you can withdraw it below.");
    expect(out).not.toContain("would revert");
    expect(out).not.toContain("RuleOff");
  });
  it("for a loan still shows what protect would do", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", healthFactor: "1.10", receipts: [], protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("Protect would revert");
    expect(out).toContain("RuleOff()");
    expect(out).not.toContain('data-testid="no-debt"');
  });
});
