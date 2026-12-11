import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WeekendResult } from "@/lib/weekendApi";

const ADDRESS = "0x0000000000000000000000000000000000000116";

const state = vi.hoisted(() => ({
  health: null as unknown,
  weekendCalls: 0,
  resolveWeekend: (_: unknown) => {},
}));

vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/sharedConfig", () => ({
  readSharedConfig: async () => ({ mode: "mainnet", forkLabel: "", guardDeployed: false, builderCode: { value: "0x", isTestValue: true } }),
}));
vi.mock("@/lib/gapApi", () => ({ fetchGaps: async () => ({ kind: "error", message: "GAPS-ERROR" }) }));
vi.mock("@/lib/healthApi", () => ({ fetchHealth: async () => state.health }));
vi.mock("@/lib/weekendApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchWeekend: () => {
    state.weekendCalls++;
    return new Promise((resolve) => {
      state.resolveWeekend = resolve;
    });
  },
}));

const { default: HealthPage } = await import("./page");
const { WeekendLoading, WeekendPanel } = await import("../WeekendPanel");

const loan = {
  kind: "loan",
  address: ADDRESS,
  healthFactor: "1.42",
  healthFactorWad: 1_420_000_000_000_000_000n,
  collateralUsd: "1000.00",
  debtUsdc: "500.00",
  marginPercent: "29.6",
  stocks: [],
};

/** Reads a stream in steps: each step returns what the server sent until no chunk arrives for a moment. A read still waiting carries over to the next step. */
function stepReader(stream: ReadableStream<Uint8Array>): () => Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  return async () => {
    let out = "";
    for (;;) {
      pending ??= reader.read();
      const next = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), 50))]);
      if (next === null) return out;
      pending = null;
      if (next.done) return out;
      out += decoder.decode(next.value);
    }
  };
}

beforeEach(() => {
  state.weekendCalls = 0;
  state.health = { kind: "ok", view: loan };
});

describe("the health result shows before the weekend panel", () => {
  it("sends the health factor while the weekend read still runs, with the weekend box in its loading state", async () => {
    const stream = await renderToReadableStream(await HealthPage({ params: Promise.resolve({ address: ADDRESS }) }));
    const readSoFar = stepReader(stream);
    const first = await readSoFar();
    expect(first).toContain('data-testid="health-factor"');
    expect(first).toContain("1.42");
    expect(first).toContain('data-testid="weekend-loading"');
    expect(first).not.toContain("Aave&#x27;s stock prices are live.");
    expect(state.weekendCalls).toBe(1);

    state.resolveWeekend({ kind: "ok", view: { kind: "live" } } satisfies WeekendResult);
    const rest = await readSoFar();
    expect(rest).toContain("Aave&#x27;s stock prices are live.");
  });

  it("keeps the gap panel with the health result: it is sent before the weekend read ends", async () => {
    const stream = await renderToReadableStream(await HealthPage({ params: Promise.resolve({ address: ADDRESS }) }));
    const first = await stepReader(stream)();
    expect(first).toContain('data-testid="weekend-loading"');
    expect(first).toContain("Biggest overnight price move since Sep 1");
    expect(first.indexOf('data-testid="weekend-loading"')).toBeLessThan(first.indexOf("Biggest overnight price move"));
  });

  it("reads no weekend prices when the address has no loan or the health read failed", async () => {
    for (const health of [{ kind: "ok", view: { kind: "noLoan" } }, { kind: "error", message: "We couldn't load this loan." }]) {
      state.health = health;
      const stream = await renderToReadableStream(await HealthPage({ params: Promise.resolve({ address: ADDRESS }) }));
      await stream.allReady;
      await new Response(stream).text();
    }
    expect(state.weekendCalls).toBe(0);
  });
});

describe("the weekend loading box", () => {
  it("has the one-line panel's box and line, so a live, no-calendar or failed answer takes its place without a jump", () => {
    const loading = renderToStaticMarkup(<WeekendLoading />);
    const live = renderToStaticMarkup(<WeekendPanel result={{ kind: "ok", view: { kind: "live" } }} />);
    const failed = renderToStaticMarkup(<WeekendPanel result={{ kind: "error", message: "x" }} />);
    const shape = (html: string) => [html.match(/<section class="t-weekend"/g)?.length, html.match(/<p class="t-wk-line"/g)?.length, html.match(/<(div|p|section) /g)?.length];
    expect(shape(loading)).toEqual(shape(live));
    expect(shape(loading)).toEqual(shape(failed));
  });
  it("is a busy status region with a name for screen readers", () => {
    const loading = renderToStaticMarkup(<WeekendLoading />);
    expect(loading).toContain('role="status"');
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain("Loading weekend prices");
  });
});
