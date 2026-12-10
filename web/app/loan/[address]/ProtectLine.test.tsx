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
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation: null, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain('data-testid="no-debt"');
    expect(out).toContain("No debt. Your stock is still deposited: you can withdraw it in the Withdraw tab below.");
    expect(out).not.toContain("would revert");
    expect(out).not.toContain("RuleOff");
  });
  it("says protect can run now, in plain words, when the check says it would succeed", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.10", receipts: [], liquidation: null, protectCheck: { kind: "wouldSucceed" } as LoanView["protectCheck"] };
    expect(await html(<ProtectLine view={view} />)).toContain("Protect can run now.");
  });
  it("for a loan still shows what protect would do", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.10", receipts: [], liquidation: null, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("Protect would not run now.");
    expect(out).toContain("The guard is off for this loan, so protect cannot run.");
    expect(out).not.toContain("RuleOff");
    expect(out).not.toContain('data-testid="no-debt"');
  });
  it("after a partial liquidation and the owner's own repay does not say a liquidator closed the loan", async () => {
    const partial = { txHash: "0x1", blockNumber: 1, liquidator: "0x2", stockSymbol: "NVDAc", stockDecimals: 8, debtRepaid: 1_500_000_000n, collateralSeized: 900_000_000n, restoredPremiumRay: null };
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation: partial, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).not.toContain("closed the loan");
    expect(out).toContain("A liquidation took part of your stock (see Liquidated above).");
  });
  it("with no debt after a liquidation does not say the stock is all still there", async () => {
    const liquidation = { txHash: "0x1", blockNumber: 1, liquidator: "0x2", stockSymbol: "NVDAc", stockDecimals: 8, debtRepaid: 1n, collateralSeized: 2n, restoredPremiumRay: null };
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("No debt. A liquidation took part of your stock (see Liquidated above). The stock that is left is still deposited: you can withdraw it in the Withdraw tab below.");
    expect(out).not.toContain("Your stock is still deposited");
  });
  it("with no debt while the history is still being read does not imply there was no liquidation", async () => {
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "reading", receipts: [], liquidation: null, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("still reading past activity");
    expect(out).toContain("cannot yet say whether a liquidation took part");
    expect(out).not.toContain("Your stock is still deposited");
  });
});
