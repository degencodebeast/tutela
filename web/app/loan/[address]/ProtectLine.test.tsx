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
    expect(out).toContain("You have no debt. You can withdraw your stock below.");
    expect(out).not.toContain("would revert");
    expect(out).not.toContain("RuleOff");
  });
  it("says protect can run now, in plain words, when the check says it would succeed", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.10", receipts: [], liquidation: null, protectCheck: { kind: "wouldSucceed" } as LoanView["protectCheck"] };
    expect(await html(<ProtectLine view={view} />)).toContain("Your loan is below its trigger. The guard can step in now.");
  });
  it("above the trigger says only that there is nothing to do", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.40", receipts: [], liquidation: null, protectCheck: { kind: "wouldRevert", reason: "HealthAboveTrigger(hf=1400000000000000000)" } as LoanView["protectCheck"] };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain(">Your loan is above its trigger, so the guard has nothing to do.<");
    expect(out).not.toContain("step in right now");
  });
  it("an unknown refusal says the guard cannot step in once, never twice", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.10", receipts: [], liquidation: null, protectCheck: { kind: "wouldRevert", reason: "Mystery()" } as LoanView["protectCheck"] };
    const out = await html(<ProtectLine view={view} />);
    expect(out.match(/can&#x27;t step in right now|cannot run now/g)).toHaveLength(1);
  });
  it("for a loan still shows what protect would do", async () => {
    const view: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.10", receipts: [], liquidation: null, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("The guard can&#x27;t step in right now. ");
    expect(out).toContain("The guard is off for this loan, so protect cannot run.");
    expect(out).not.toContain("RuleOff");
    expect(out).not.toContain('data-testid="no-debt"');
  });
  it("after a partial liquidation and the owner's own repay does not say a liquidator closed the loan", async () => {
    const partial = { txHash: "0x1", blockNumber: 1, liquidator: "0x2", stockSymbol: "NVDAc", stockDecimals: 8, debtRepaid: 1_500_000_000n, collateralSeized: 900_000_000n, restoredPremiumRay: null };
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation: partial, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).not.toContain("closed the loan");
    expect(out).toContain("A liquidator took some of your stock, as shown under Liquidated.");
  });
  it("with no debt after a liquidation does not say the stock is all still there", async () => {
    const liquidation = { txHash: "0x1", blockNumber: 1, liquidator: "0x2", stockSymbol: "NVDAc", stockDecimals: 8, debtRepaid: 1n, collateralSeized: 2n, restoredPremiumRay: null };
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("You have no debt. A liquidator took some of your stock, as shown under Liquidated. You can withdraw the rest below.");
    expect(out).not.toContain("You can withdraw your stock below.");
  });
  it("with no debt while the history is still being read does not imply there was no liquidation", async () => {
    const view: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "reading", receipts: [], liquidation: null, protectCheck: revert };
    const out = await html(<ProtectLine view={view} />);
    expect(out).toContain("You have no debt. You can withdraw your stock below. We&#x27;re still checking if a liquidator took any of it.");
  });
});
