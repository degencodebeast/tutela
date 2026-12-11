import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "./loanApi";

const calls = vi.hoisted(() => ({ timeouts: [] as (number | undefined)[] }));
vi.mock("./apiClient", () => ({
  // A server that never answers: the promise never settles on its own.
  apiRequest: (_endpoint: string, _address: string, timeoutMs?: number) => {
    calls.timeouts.push(timeoutMs);
    return new Promise<Response>(() => {});
  },
}));

const { fetchWeekend, WEEKEND_ERROR_TEXT, WEEKEND_TIMEOUT_MS } = await import("./weekendApi");

const ADDRESS = "0x0000000000000000000000000000000000000117" as Address;

afterEach(() => {
  vi.useRealTimers();
  calls.timeouts = [];
});

describe("fetchWeekend time limit", () => {
  it("gives the weekend error line when the server never answers, at the limit and not before", async () => {
    vi.useFakeTimers();
    let settled: unknown = null;
    void fetchWeekend(ADDRESS).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(WEEKEND_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toEqual({ kind: "error", message: WEEKEND_ERROR_TEXT });
  });

  it("is shorter than the page tests' 15 s wait, at most the mainnet call limit, and is the limit of the call itself", async () => {
    expect(WEEKEND_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    vi.useFakeTimers();
    void fetchWeekend(ADDRESS);
    await vi.advanceTimersByTimeAsync(WEEKEND_TIMEOUT_MS);
    expect(calls.timeouts).toEqual([WEEKEND_TIMEOUT_MS]);
  });
});
