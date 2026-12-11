import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";

// These tests draw the page on the server, where no read runs: the state is given as one that this page read just now.
vi.mock("./useLiveGuard", () => ({ useLiveGuard: (view: object) => ({ read: { kind: "now", view, startedAt: Date.now() }, readSoon: () => {}, readNow: async () => null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: null, walletReady: false }), WalletBar: () => null }));

const { GuardPanel } = await import("./GuardPanel");

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const view = (kind: string, active = true, extra: Record<string, unknown> = {}) =>
  ({
    address: "0x0000000000000000000000000000000000000114", mode: "fork", label: null, hasLoan: true,
    healthFactor: "1.30", healthFactorWad: 1_300_000_000_000_000_000n,
    bounds: { minTrigger: 112, maxTrigger: 139, minTargetGap: 8, maxTarget: 160 },
    rule: { active, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
    approvals: { giver: true, taker: true }, allowanceLeft: 1_000_000_000n, supplied: 0n, minSlice: 0n, debtUnits: 1_750_000_000n,
    holdings: [], status: { kind }, stuckReason: null, wait: null, protectPreview: null, cannotAct: null, ...extra,
  }) as unknown as GuardView;

const render = (kind: string, extra: Record<string, unknown> = {}) => html(<GuardPanel view={view(kind, true, extra)} suffix="0x" payLines={[]} feePercent="0.1" />);

/** The pressed state of the On and Off buttons, read from the markup. */
function pressed(out: string): { on: string; off: string } {
  const m = [...out.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>(On|Off)<\/button>/g)];
  const get = (label: string) => m.find((x) => x[2] === label)?.[1] ?? "missing";
  return { on: get("On"), off: get("Off") };
}
const word = (out: string) => out.match(/data-testid="guard-word"[^>]*>([^<]*)</)?.[1] ?? null;

describe("the guard switch beside the banner and the plate", () => {
  it.each(["approvalsRemoved", "allowanceTooLow", "notEnoughStock"])("%s: neither side pressed, the word says the guard cannot act", async (kind) => {
    const out = await render(kind);
    expect(pressed(out)).toEqual({ on: "false", off: "false" });
    expect(word(out)).toBe("Guard cannot act");
    expect(out).toContain('aria-describedby="guard-switch-word"');
    expect(out).toContain('id="guard-switch-word"');
    expect(out).toMatch(/id="guard-banner-text">[^<]*(can&#x27;t step in|is too low|isn&#x27;t enough)/);
    expect(out).not.toContain("The guard is off");
  });
  it("stopped: Off pressed, the word says stopped", async () => {
    const out = await render("stopped");
    expect(pressed(out)).toEqual({ on: "false", off: "true" });
    expect(word(out)).toBe("Guard stopped");
  });
  it.each(["stockPaused", "pricesTooOld"])("%s: On pressed with the word waiting, the banner says waiting", async (kind) => {
    const out = await render(kind);
    expect(pressed(out)).toEqual({ on: "true", off: "false" });
    expect(word(out)).toBe("Guard waiting");
    expect(out).toMatch(/the guard (can&#x27;t step in yet|is waiting for a new one)/);
  });
  it.each(["on", "stuck"])("%s: On pressed with the word on", async (kind) => {
    const out = await render(kind);
    expect(pressed(out)).toEqual({ on: "true", off: "false" });
    expect(word(out)).toBe("Guard on");
  });
  it("waiting: On pressed with the word waiting", async () => {
    const out = await render("waiting", { wait: { kind: "cooldown", endsAt: 1 } });
    expect(pressed(out)).toEqual({ on: "true", off: "false" });
    expect(word(out)).toBe("Guard waiting");
  });
  it("stuck with cannotAct from the server: neither side pressed, the banner names the fix", async () => {
    const out = await render("stuck", { cannotAct: "allowance", stuckReason: "text the page must not read" });
    expect(pressed(out)).toEqual({ on: "false", off: "false" });
    expect(word(out)).toBe("Guard cannot act");
    expect(out).toContain("Your health factor is below 1.00, and your guard limit is too low to help.");
    expect(out).toContain("Raise limit");
  });
  it("stuck without the field (an older server): On pressed as before", async () => {
    const out = await render("stuck", { stuckReason: "Loan is below 1. The allowance limits this protect, so it cannot bring the loan back; the guard cannot act." });
    expect(pressed(out)).toEqual({ on: "true", off: "false" });
  });
  it("stuck with the slice cap: neither side, the banner names repaying and On points at it", async () => {
    const out = await render("stuck", { cannotAct: "cap" });
    expect(pressed(out)).toEqual({ on: "false", off: "false" });
    expect(out).toContain("Repay part of your loan.");
    expect(out).toContain('id="guard-banner-text"');
  });
  it("stuck with a limit that clears by itself: On with the waiting word", async () => {
    const out = await render("stuck", { cannotAct: "waits" });
    expect(pressed(out)).toEqual({ on: "true", off: "false" });
    expect(word(out)).toBe("Guard waiting");
  });
});
