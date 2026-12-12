import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const ADDRESS = "0x0000000000000000000000000000000000000116";
const state = vi.hoisted(() => ({ kind: "loan", history: "complete" }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/sharedConfig", () => ({
  readSharedConfig: async () => ({ mode: "fork", forkLabel: "Replay on a copy of Base", guardDeployed: true, builderCode: { value: "0x", isTestValue: true } }),
}));
vi.mock("@/lib/guardApi", () => ({ fetchGuard: async () => ({ kind: "error", message: "unused" }) }));
vi.mock("@/lib/weekendApi", () => ({ fetchWeekendWarning: async () => null }));
vi.mock("./LoanOpened", () => ({
  LoanOpenedCard: () => null,
  ArrivalWait: ({ active, children }: { active?: boolean; children: unknown }) => (
    <div data-arrival={String(active ?? true)}>{children as never}</div>
  ),
}));
vi.mock("./HistoryWait", () => ({ HistoryWait: ({ reading }: { reading: boolean }) => <i data-history-wait={String(reading)} /> }));
vi.mock("@/lib/loanApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchLoan: async () => ({
    kind: "ok",
    view: { kind: state.kind, healthFactor: "1.30", receipts: [], address: ADDRESS, mode: "fork", history: state.history, liquidation: null, protectCheck: { kind: "wouldRevert", reason: "RuleOff()" } },
  }),
}));
const { default: LoanPage } = await import("./page");

async function page(): Promise<string> {
  const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
  await stream.allReady;
  return new Response(stream).text();
}

describe("the loan page keeps one tree when the debt goes to zero", () => {
  it("a loan with debt: the arrival wrapper is there, not active", async () => {
    Object.assign(state, { kind: "loan", history: "complete" });
    expect(await page()).toContain('data-arrival="false"');
  });
  it("a loan with no debt: the same wrapper, active", async () => {
    Object.assign(state, { kind: "noDebt", history: "complete" });
    expect(await page()).toContain('data-arrival="true"');
  });
});

describe("a loan with no debt whose history is still loading reads again", () => {
  it("no debt and the history loading: the wait reads again", async () => {
    Object.assign(state, { kind: "noDebt", history: "reading" });
    expect(await page()).toContain('data-history-wait="true"');
  });
  it("no debt and the history complete: no reading again", async () => {
    Object.assign(state, { kind: "noDebt", history: "complete" });
    expect(await page()).toContain('data-history-wait="false"');
  });
  it("a loan with debt and the history loading: no reading again (the guard reads keep it fresh)", async () => {
    Object.assign(state, { kind: "loan", history: "reading" });
    expect(await page()).toContain('data-history-wait="false"');
  });
});
