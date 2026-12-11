import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGaps, parseGaps } from "./gapApi";

beforeEach(() => {
  vi.stubEnv("TUTELA_API_TOKEN", "unit-test-value");
  vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const WINDOW = "Chainlink feed data on Base, Sep 1 to Dec 1, 2026";
const row = { symbol: "NVDA", percent: "7.13", direction: "down", date: "2026-10-09", historyFrom: "2026-09-01", before: "201.50", after: "187.14" };

describe("parseGaps", () => {
  it("reads each row with its own fields", () => {
    expect(parseGaps({ window: WINDOW, stocks: [row] })).toEqual({ window: WINDOW, gaps: [row] });
  });
  it("rejects a row with a wrong direction or a missing field", () => {
    expect(() => parseGaps({ window: WINDOW, stocks: [{ ...row, direction: "sideways" }] })).toThrow();
    expect(() => parseGaps({ window: WINDOW, stocks: [{ symbol: "NVDA" }] })).toThrow();
    expect(() => parseGaps({})).toThrow();
    expect(() => parseGaps({ stocks: [row] })).toThrow();
  });
});

describe("fetchGaps", () => {
  it("calls the fixed gap route with no address and returns the rows", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ window: WINDOW, stocks: [row] })));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchGaps();
    expect(result).toEqual({ kind: "ok", data: { window: WINDOW, gaps: [row] } });
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe("http://api.test:9/api/gap");
    expect(init.headers).toEqual({ Authorization: "Bearer unit-test-value" });
    expect(init.redirect).toBe("error");
  });
  it("gives an error result when the server is not ready or unreachable", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    expect((await fetchGaps()).kind).toBe("error");
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    expect(await fetchGaps()).toEqual({ kind: "error", message: "We couldn't load past price moves." });
  });
});
