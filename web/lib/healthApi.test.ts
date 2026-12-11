import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchHealth } from "./healthApi";
import type { Address } from "./loanApi";

beforeEach(() => {
  vi.stubEnv("TUTELA_API_TOKEN", "unit-test-value");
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
    expect(result).toEqual({ kind: "error", message: "Could not load live loan data. Try again in a minute." });
  });

  it("keeps the generic message for other failures", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 502 }));
    const result = await fetchHealth(address);
    expect(result).toEqual({ kind: "error", message: "We couldn't load this loan. Check the address and try again." });
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    expect(await fetchHealth(address)).toEqual({ kind: "error", message: "We can't reach our server. Try again in a minute." });
  });
});
