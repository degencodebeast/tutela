import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const ADDRESS = "0x0000000000000000000000000000000000000115";
const state = vi.hoisted(() => ({ guard: { kind: "ok", view: { rule: { active: false } } } as { kind: string; view?: { rule: { active: boolean } }; message?: string } }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/sharedConfig", () => ({
  readSharedConfig: async () => ({ mode: "mainnet", forkLabel: "", guardDeployed: true, builderCode: { value: "0x", isTestValue: true } }),
}));
vi.mock("@/lib/guardApi", () => ({ fetchGuard: async () => state.guard }));
vi.mock("@/lib/weekendApi", () => ({ fetchWeekendWarning: async () => null }));
vi.mock("./GuardPanel", () => ({ GuardPanel: () => null }));
vi.mock("./LoanOpened", () => ({ LoanOpenedCard: () => <p>CARD</p>, ArrivalWait: ({ children }: { children: unknown }) => children }));
vi.mock("@/lib/loanApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchLoan: async () => ({
    kind: "ok",
    view: { kind: "loan", healthFactor: "1.30", receipts: [], address: ADDRESS, mode: "mainnet", history: "complete", liquidation: null, protectCheck: { kind: "wouldRevert", reason: "RuleOff()" } },
  }),
}));
const { default: LoanPage } = await import("./page");

async function page(): Promise<string> {
  const stream = await renderToReadableStream(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) }));
  await stream.allReady;
  return new Response(stream).text();
}

describe("the loan-open card on the loan page", () => {
  it("can show while the guard is off: its button leads to the setup form", async () => {
    state.guard = { kind: "ok", view: { rule: { active: false } } };
    expect(await page()).toContain("CARD");
  });
  it("never shows while the guard is on: there is no setup form for its button", async () => {
    state.guard = { kind: "ok", view: { rule: { active: true } } };
    expect(await page()).not.toContain("CARD");
  });
  it("never shows when the guard could not be read", async () => {
    state.guard = { kind: "error", message: "no" };
    expect(await page()).not.toContain("CARD");
  });
});
