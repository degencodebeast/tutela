import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchBorrowInfo } from "./borrowApi";
import { fetchGuard } from "./guardApi";
import { fetchLoan, type Address } from "./loanApi";

const address = "0x00000000000000000000000000000000000000a1" as Address;
const log = vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(() => {
  vi.stubEnv("TUTELA_API_TOKEN", "unit-test-value");
  log.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a server answer that is not ok", () => {
  it.each([
    ["loan", () => fetchLoan(address), "We couldn't load this loan. Try again in a minute."],
    ["guard", () => fetchGuard(address), "We couldn't load the guard. Try again in a minute."],
    ["borrow", () => fetchBorrowInfo(address), "We couldn't load the borrow rate. Try again in a minute."],
  ] as const)("the %s read says so in plain words, and only the log names the status", async (name, read, text) => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 502 }));
    expect(await read()).toEqual({ kind: "error", message: text });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toBe(`${name} read failed: status 502`);
  });
});

describe("a missing server token", () => {
  it("says something went wrong on our side, never the setup words", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "");
    const out = await fetchGuard(address);
    expect(out).toEqual({ kind: "error", message: "Something went wrong on our side. Try again later." });
  });
});
