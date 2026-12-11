import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HOW_IT_WORKS, knownLimits } from "@/lib/limits";
import { guardLimits } from "@/lib/termsConfig";

const ADDRESS = "0x0000000000000000000000000000000000000114";

vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/sharedConfig", () => ({
  readSharedConfig: async () => ({
    mode: "fork", forkLabel: "Replay on a copy of Base", guardDeployed: true, builderCode: { value: "0x", isTestValue: true },
  }),
}));
vi.mock("@/lib/guardApi", () => ({ fetchGuard: async () => ({ kind: "error", message: "unused" }) }));
vi.mock("@/lib/weekendApi", () => ({ fetchWeekendWarning: async () => null, fetchWeekend: async () => ({ kind: "ok", view: { kind: "none" } }) }));
vi.mock("@/lib/gapApi", () => ({ fetchGaps: async () => ({ kind: "error", message: "unused" }) }));
vi.mock("@/lib/healthApi", () => ({ fetchHealth: async () => ({ kind: "ok", view: { kind: "noLoan" } }) }));
vi.mock("@/lib/loanApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchLoan: async () => ({ kind: "ok", view: { kind: "noLoan", address: ADDRESS, mode: "fork", history: "complete", liquidation: null, protectCheck: { kind: "wouldRevert", reason: "RuleOff()" } } }),
}));

const { LimitsBlock } = await import("./LimitsBlock");
const { default: HealthPage } = await import("./health/[address]/page");
const { default: LoanPage } = await import("./loan/[address]/page");

async function html(node: unknown): Promise<string> {
  const stream = await renderToReadableStream(node as never);
  await stream.allReady;
  return new Response(stream).text();
}

const escaped = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("'", "&#x27;").replaceAll('"', "&quot;");

function expectBlock(out: string): void {
  expect(out).toContain(">How it works</h2>");
  expect(out).toContain(">Known limits</h2>");
  expect(out).toContain(escaped(HOW_IT_WORKS));
  const lines = knownLimits(guardLimits());
  for (const line of lines) expect(out).toContain(escaped(line));
  expect(out.match(/data-limit-line/g)?.length).toBe(lines.length);
  expect(out.indexOf("How it works")).toBeLessThan(out.indexOf("Known limits"));
}

describe("LimitsBlock", () => {
  it("shows How it works and every known limit, each limit in its own list item", async () => {
    expectBlock(await html(<LimitsBlock />));
  });
});

describe("the block on the pages", () => {
  it("shows on the health page", async () => {
    expectBlock(await html(await HealthPage({ params: Promise.resolve({ address: ADDRESS }) })));
  });
  it("shows on the loan page", async () => {
    expectBlock(await html(await LoanPage({ params: Promise.resolve({ address: ADDRESS }) })));
  });
});

describe("the Known limits heading", () => {
  it("has an anchor, so the guard form can link to it on the same page", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { LimitsBlock: Block } = await import("./LimitsBlock");
    expect(renderToStaticMarkup(<Block />)).toMatch(/<h2 class="t-how-limits" id="known-limits"( tabindex="-1")?>Known limits<\/h2>/);
  });
});
