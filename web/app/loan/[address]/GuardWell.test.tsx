import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: null, walletReady: false }), WalletBar: () => null }));

const { GuardPanel } = await import("./GuardPanel");

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const view = (over: Partial<GuardView>) =>
  ({
    address: "0x0000000000000000000000000000000000000114", mode: "fork", label: null, hasLoan: true,
    healthFactor: "1.30", healthFactorWad: 1_300_000_000_000_000_000n,
    bounds: { minTrigger: 112, maxTrigger: 139, minTargetGap: 8, maxTarget: 160 },
    rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
    approvals: { giver: true, taker: true }, allowanceLeft: 1_000_000_000n, supplied: 0n, minSlice: 0n, debtUnits: 1_750_000_000n,
    holdings: [], status: { kind: "on" }, stuckReason: null, wait: null, protectPreview: null, ...over,
  }) as unknown as GuardView;

const panel = (v: GuardView) => <GuardPanel view={v} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" />;

describe("the debt in the health panel", () => {
  it("states the debt in USDC with a thousands comma and two decimals", async () => {
    const out = await html(panel(view({})));
    expect(out).toContain("Your loan. Liquidation at 1.00. Debt 1,750.00 USDC.");
  });
  it("keeps cents", async () => {
    const out = await html(panel(view({ debtUnits: 1_398_050_000n })));
    expect(out).toContain("Debt 1,398.05 USDC.");
  });
  it("leaves the debt out when the loan has none", async () => {
    const out = await html(panel(view({ hasLoan: false, healthFactor: null, healthFactorWad: null, debtUnits: 0n })));
    expect(out).toContain("Your loan. Liquidation at 1.00.");
    expect(out).not.toContain("Debt ");
  });
});
