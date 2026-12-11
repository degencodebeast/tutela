import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const FORK = "Replay on a copy of Base";
const ADDRESS = "0x0000000000000000000000000000000000000114";
const liquidation = {
  txHash: `0x${"cd".repeat(32)}`, blockNumber: 62300200, liquidator: "0x2222222222222222222222222222222222222222", stockSymbol: "NVDAc", stockDecimals: 8,
  debtRepaid: 900_000_000n, collateralSeized: 520_000_000n,
};

const state = vi.hoisted(() => ({ history: "complete", withLiquidation: true, loan: false }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/sharedConfig", () => ({
  readSharedConfig: async () => ({ mode: "fork", forkLabel: FORK, guardDeployed: true, builderCode: { value: "0x", isTestValue: true } }),
}));
vi.mock("@/lib/guardApi", () => ({ fetchGuard: async () => ({ kind: "error", message: "unused" }) }));
vi.mock("@/lib/weekendApi", () => ({ fetchWeekendWarning: async () => null }));
vi.mock("@/lib/loanApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchLoan: async () => ({
    kind: "ok",
    view: { kind: state.loan ? "loan" : "noLoan", healthFactor: "1.30", receipts: [], address: ADDRESS, mode: "fork", history: state.history, liquidation: state.withLiquidation ? liquidation : null, protectCheck: { kind: "wouldRevert", reason: "RuleOff()" } },
  }),
}));

const { default: LoanPage } = await import("./page");

describe("the loan page for an address with no loan and no stock", () => {
  it("shows the fork label once, above the liquidated panel", async () => {
    const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
    await stream.allReady;
    const out = await new Response(stream).text();
    expect(out.split(FORK).length - 1).toBe(1);
    expect(out.indexOf(FORK)).toBeLessThan(out.indexOf('data-testid="liquidated"'));
  });
  it("says the wallet has no stock loan on Aave yet, with two actions and no word spoke", async () => {
    state.history = "complete";
    state.withLiquidation = false;
    const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
    await stream.allReady;
    const out = await new Response(stream).text();
    expect(out).toContain("This wallet has no stock loan on Aave yet.");
    expect(out).toMatch(/<a [^>]*href="\/borrow"[^>]*>Borrow against your stock<\/a>/);
    expect(out).toMatch(/<a [^>]*href="\/health"[^>]*>Check another address<\/a>/);
    expect(out).not.toContain("spoke");
    // With no loan there is nothing to protect: no protect line at all.
    expect(out).not.toContain("The guard can&#x27;t step in right now.");
    expect(out).not.toContain('data-testid="revert-reason"');
    state.withLiquidation = true;
  });
  it("while the history is still being read, says so and never implies nothing was liquidated", async () => {
    state.history = "reading";
    state.withLiquidation = false;
    const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
    await stream.allReady;
    const out = await new Response(stream).text();
    expect(out).toContain("We&#x27;re loading this loan&#x27;s history. If it was liquidated, you should see it here.");
    expect(out).toContain('data-testid="history-reading"');
    expect(out).not.toContain('data-testid="liquidated"');
  });
  it("a liquidation found before the history is complete still shows", async () => {
    state.history = "reading";
    state.withLiquidation = true;
    const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
    await stream.allReady;
    const out = await new Response(stream).text();
    expect(out).toContain('data-testid="liquidated"');
  });
  it("never refreshes itself: one failed read would destroy the guard form (a plain Check again link instead)", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    expect(readFileSync(path.join(here, "page.tsx"), "utf8")).not.toMatch(/HistoryRefresh|ReceiptLooking|router\.refresh/);
    state.history = "reading";
    state.withLiquidation = false;
    const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
    await stream.allReady;
    const out = await new Response(stream).text();
    expect(out).toContain(`href="/loan/${ADDRESS}"`);
    expect(out).toContain("Check again");
  });
  it("passes the real history value to the receipts list: reading says reading, complete says none found", async () => {
    state.loan = true;
    state.withLiquidation = false;
    const render = async () => {
      const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
      await stream.allReady;
      return new Response(stream).text();
    };
    state.history = "reading";
    const reading = await render();
    expect(reading).toContain("We&#x27;re loading this loan&#x27;s history.");
    expect(reading).not.toContain("No rescues yet");
    state.history = "complete";
    const complete = await render();
    expect(complete).toContain("No rescues yet.");
    expect(complete).not.toContain('data-testid="history-reading"');
    state.loan = false;
  });
});
