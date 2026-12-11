import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";
import type { Liquidation } from "@/lib/loanApi";

// These tests draw the page on the server, where no read runs: the state is given as one that this page read just now.
vi.mock("./useLiveGuard", () => ({ useLiveGuard: (view: object) => ({ read: { kind: "now", view, startedAt: Date.now() }, readSoon: () => {}, readNow: async () => null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: null, walletReady: false }), WalletBar: () => null }));

const estimateNow = vi.hoisted(() => ({ value: { kind: "reading" } as unknown }));
vi.mock("./useEstimate", () => ({ useEstimate: () => ({ kind: "reading" }), useActiveEstimate: () => estimateNow.value }));

const { GuardPanel } = await import("./GuardPanel");
const { LiquidatedPanel } = await import("./LiquidatedPanel");

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const FORK = "Replay on a copy of Base";
const liquidation: Liquidation = {
  txHash: `0x${"cd".repeat(32)}`, blockNumber: 62300200, liquidator: "0x2222222222222222222222222222222222222222", stockSymbol: "NVDAc", stockDecimals: 8,
  debtRepaid: 900_000_000n, collateralSeized: 520_000_000n, restoredPremiumRay: 0n,
};
const bounds = { minTrigger: 112, maxTrigger: 139, minTargetGap: 8, maxTarget: 160 };
const view = (over: Partial<GuardView>) =>
  ({
    address: "0x0000000000000000000000000000000000000114", mode: "fork", label: FORK, hasLoan: false, healthFactor: null, healthFactorWad: null,
    bounds, rule: { active: false, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
    approvals: { giver: false, taker: false }, allowanceLeft: 0n, supplied: 0n, minSlice: 0n, debtUnits: 0n,
    holdings: [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: 480_000_000n, underlying: "0x0000000000000000000000000000000000000005" }],
    status: { kind: "off" }, stuckReason: null, wait: null, protectPreview: null, ...over,
  }) as unknown as GuardView;

const page = (v: GuardView) => (
  <GuardPanel
    view={v}
    suffix="0x"
    limitsText="" payLines={[]}
    feePercent="0.1"
    liquidated
    afterHealth={<LiquidatedPanel liquidation={liquidation} mode={v.mode} />}
  />
);

describe("the liquidated loan page", () => {
  it("shows the fork label once", async () => {
    const out = await html(page(view({})));
    expect(out.split(FORK).length - 1).toBe(1);
  });
  it("hides the setup form when the loan has no debt", async () => {
    const out = await html(page(view({})));
    expect(out).not.toContain("Set up the guard");
    expect(out).not.toContain("Sign 1 of 2");
  });
  it("keeps the setup form for a loan with debt", async () => {
    const out = await html(page(view({ hasLoan: true, healthFactor: "1.30", healthFactorWad: 1_300_000_000_000_000_000n })));
    expect(out).toContain("Set up the guard");
  });
  it("with no debt after a liquidation the plate says Liquidation found, not Liquidated", async () => {
    const out = await html(page(view({})));
    expect(out).toMatch(/data-testid="guard-plate"[^>]*>(?:<[^>]*>)*Liquidation found/);
  });
  it("shows no debt as a small plate, not as the large health number", async () => {
    const out = await html(page(view({})));
    expect(out).toMatch(/class="t-hf-none"[^>]*data-testid="health-factor"|data-testid="health-factor"[^>]*class="t-hf-none"/);
    expect(out).toContain("No debt");
  });
  it("lays the notice out as a heading row and a statement, not a squeezed flex row", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="fork" />);
    expect(out).toContain("t-liq");
    expect(out).not.toContain("t-msg");
  });
});

describe("the money panel of a loan with no debt", () => {
  const tabs = (out: string) => [...out.matchAll(/<button[^>]*role="tab"[^>]*>(?:Repay|Withdraw|Supply)<\/button>/g)].map((m) => m[0]);
  it("opens on Withdraw and offers no active Repay", async () => {
    const out = await html(page(view({})));
    const [repay, withdraw] = tabs(out);
    expect(withdraw).toContain('aria-selected="true"');
    expect(repay).toContain('aria-selected="false"');
    expect(repay).toContain("disabled");
    expect(out).not.toContain("Repay the rest");
  });
  it("keeps Repay open and first for a loan with debt", async () => {
    const out = await html(page(view({ hasLoan: true, debtUnits: 5_000_000n, healthFactor: "1.30", healthFactorWad: 1_300_000_000_000_000_000n })));
    const [repay] = tabs(out);
    expect(repay).toContain('aria-selected="true"');
    expect(repay).not.toContain("disabled");
  });
});

describe("the rule line and the actions of a guard that is on", () => {
  const on = view({
    hasLoan: true, debtUnits: 5_000_000n, healthFactor: "1.25", healthFactorWad: 1_250_000_000_000_000_000n, status: { kind: "on" },
    rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" }, allowanceLeft: 1_000_000_000n,
  });
  it("names the limit as the guard limit, and offers Raise guard limit and Repay or withdraw", async () => {
    const out = await html(<GuardPanel view={on} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" />);
    expect(out).toContain("Guard limit left");
    expect(out).not.toContain("Allowance left");
    expect(out).toContain("Raise guard limit");
    expect(out).toContain("Repay or withdraw");
  });
});

describe("a protect line from an older read", () => {
  const live = view({
    hasLoan: true, debtUnits: 5_000_000n, healthFactor: "1.25", healthFactorWad: 1_250_000_000_000_000_000n, status: { kind: "on" },
    rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
  });
  const line = <p data-testid="the-line">Protect would not run now.</p>;
  it("never says the guard is off beside a guard that is on", async () => {
    const out = await html(<GuardPanel view={live} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" protect={{ line, runs: false, refusal: "RuleOff()" }} />);
    expect(out).toContain("Guard on");
    expect(out).not.toContain("the-line");
  });
  it("keeps a refusal that fits the rule", async () => {
    const out = await html(<GuardPanel view={live} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" protect={{ line, runs: false, refusal: "HealthAboveTrigger(a=1)" }} />);
    expect(out).toContain("the-line");
  });
});

describe("the protect stuck page", () => {
  const stuck = view({
    hasLoan: true, healthFactor: "1.25", healthFactorWad: 1_252_900_000_000_000_000n, status: { kind: "stuck" }, stuckReason: "RepayBelowMinimum(repay=1)",
    rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
  });
  it("shows the plate from the health factor and the stuck words only in the banner", async () => {
    const out = await html(<GuardPanel view={stuck} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" />);
    expect(out).toMatch(/data-testid="guard-plate"[^>]*>(?:<[^>]*>)*Healthy/);
    expect(out).not.toContain("Protect stuck");
    expect(out).toMatch(/data-testid="guard-banner"[\s\S]*could not\. The repay would be too small to run\./);
  });
});

describe("the allowance nearly used banner", () => {
  const on = view({
    hasLoan: true, healthFactor: "1.25", healthFactorWad: 1_252_900_000_000_000_000n, status: { kind: "on" },
    rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
    allowanceLeft: 150_000_000n,
  });
  const ok = { kind: "ok", symbol: "NVDAc", priceAtTrigger: "172.50", repayUsdc: "461.95", stockSold: "2.61068190", healthFactorAfter: "1.25" };
  it("shows the amounts and a Raise guard limit button when the estimate is above the allowance", async () => {
    estimateNow.value = ok;
    const out = await html(<GuardPanel view={on} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" />);
    expect(out).toMatch(/data-testid="guard-banner"[\s\S]*Guard limit left: 1\.5 NVDAc\. One protect needs about 2\.6777 NVDAc\.[\s\S]*Raise guard limit/);
  });
  it("shows no banner when the allowance covers the estimate, or while the estimate is read", async () => {
    estimateNow.value = ok;
    expect(await html(<GuardPanel view={{ ...on, allowanceLeft: 1_000_000_000n }} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" />)).not.toContain('data-testid="guard-banner"');
    estimateNow.value = { kind: "reading" };
    expect(await html(<GuardPanel view={on} suffix="0x" limitsText="" payLines={[]} feePercent="0.1" />)).not.toContain('data-testid="guard-banner"');
  });
});
