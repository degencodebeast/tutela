import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";

// The page drawn on the server, with the read state given: "now" is a read made just now, "checking" the first read still going.
const readKind = vi.hoisted(() => ({ value: "now" as "now" | "checking" | "old" }));
vi.mock("./useLiveGuard", () => ({
  useLiveGuard: (view: object) => ({ read: { kind: readKind.value, view, startedAt: Date.now() }, readSoon: () => {}, readNow: async () => null }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: null, walletReady: false }), WalletBar: () => null }));
vi.mock("./useEstimate", () => ({ useEstimate: () => ({ kind: "reading" }), useActiveEstimate: () => ({ kind: "reading" }) }));

const { GuardPanel } = await import("./GuardPanel");

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const bounds = { minTrigger: 112, maxTrigger: 139, minTargetGap: 8, maxTarget: 160 };
const view = (over: Partial<GuardView>) =>
  ({
    address: "0x0000000000000000000000000000000000000114", mode: "fork", label: null, hasLoan: false, healthFactor: null, healthFactorWad: null,
    bounds, rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
    approvals: { giver: true, taker: true }, allowanceLeft: 100_000_000n, supplied: 480_000_000n, minSlice: 0n, debtUnits: 0n,
    holdings: [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: 480_000_000n, underlying: "0x0000000000000000000000000000000000000005" }],
    status: { kind: "on" }, stuckReason: null, wait: null, protectPreview: null, ...over,
  }) as unknown as GuardView;
const page = (v: GuardView, liquidated = false) => <GuardPanel view={v} suffix="0x" payLines={[]} feePercent="0.1" liquidated={liquidated} />;

describe("a loan with no debt", () => {
  it("shows No debt, but no Healthy plate and no trigger rail", async () => {
    readKind.value = "now";
    const out = await html(page(view({})));
    expect(out).toMatch(/data-testid="health-factor"[^>]*>No debt</);
    expect(out).not.toContain('data-testid="guard-plate"');
    expect(out).not.toContain('class="t-rail"');
  });
  it("says the guard has nothing to do until the next borrow, when the guard is on and the loan was repaid", async () => {
    readKind.value = "now";
    const out = await html(page(view({})));
    expect(out).toContain("Your loan is repaid. You can leave the guard on: it has nothing to do until you borrow again.");
    expect(out).not.toContain("The guard is still on.");
  });
  it("keeps the liquidation words and plate after a liquidation", async () => {
    readKind.value = "now";
    const out = await html(page(view({}), true));
    expect(out).toContain("A liquidator closed this loan. The guard is still on.");
    expect(out).toMatch(/data-testid="guard-plate"[^>]*>(?:<[^>]*>)*Liquidation found/);
  });
  it("hides nothing while the first read is still going or the last read is old", async () => {
    for (const kind of ["checking", "old"] as const) {
      readKind.value = kind;
      const out = await html(page(view({})));
      expect(out, kind).toContain('data-testid="guard-plate"');
      expect(out, kind).toContain('class="t-rail"');
    }
    readKind.value = "now";
  });
  it("shows the plate and the rail with debt", async () => {
    readKind.value = "now";
    const out = await html(page(view({ hasLoan: true, healthFactor: "1.40", healthFactorWad: 1_400_000_000_000_000_000n, debtUnits: 100_000_000n })));
    expect(out).toMatch(/data-testid="guard-plate"[^>]*>(?:<[^>]*>)*Healthy/);
    expect(out).toContain('class="t-rail"');
  });
});
