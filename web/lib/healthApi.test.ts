import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchHealth } from "./healthApi";
import type { Address } from "./loanApi";

beforeEach(() => {
  vi.stubEnv("TUTELA_SECRET_HEADER", "x-tutela-secret");
  vi.stubEnv("TUTELA_SECRET_VALUE", "unit-test-value");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const address = "0x00000000000000000000000000000000000000a1" as Address;

describe("fetchHealth", () => {
  it("says the chain data is not current when the server answers 503 Not ready, never old data", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "Not ready" }), { status: 503 }));
    const result = await fetchHealth(address);
    expect(result).toEqual({ kind: "error", message: "The chain data is not current right now. Try again in a minute." });
  });

  it("keeps the generic message for other failures", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 502 }));
    const result = await fetchHealth(address);
    expect(result.kind === "error" && result.message).toContain("could not be read");
  });
});
