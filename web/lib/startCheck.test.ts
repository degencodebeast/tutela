import { describe, expect, it, vi } from "vitest";
import { checkConfigAtStart } from "./startCheck";

describe("checkConfigAtStart", () => {
  it("stops with the clear message when TUTELA_CONFIG is empty", async () => {
    const stop = vi.fn();
    await checkConfigAtStart({ TUTELA_CONFIG: "" }, stop);
    expect(stop).toHaveBeenCalledOnce();
    expect(stop.mock.calls[0]?.[0]).toBe("TUTELA_CONFIG is set but empty; unset it to use config/tutela.json");
  });
  it("stops when TUTELA_CONFIG names a file outside the fixed list", async () => {
    const stop = vi.fn();
    await checkConfigAtStart({ TUTELA_CONFIG: "config/other.json" }, stop);
    expect(stop.mock.calls[0]?.[0]).toContain("TUTELA_CONFIG must be one of");
  });
  it("stops a test wallet build that serves the mainnet config", async () => {
    const stop = vi.fn();
    await checkConfigAtStart({ TUTELA_CONFIG: "config/tutela.mainnet.json", TUTELA_TEST_WALLET: "1" }, stop);
    expect(stop.mock.calls[0]?.[0]).toContain("test wallet");
    const vercel = vi.fn();
    await checkConfigAtStart({ TUTELA_TEST_WALLET: "1", VERCEL: "1" }, vercel);
    expect(vercel.mock.calls[0]?.[0]).toContain("test wallet");
    const fork = vi.fn();
    await checkConfigAtStart({ TUTELA_TEST_WALLET: "1" }, fork);
    expect(fork).not.toHaveBeenCalled();
  });
  it("does not stop for an unset value or either listed value", async () => {
    const stop = vi.fn();
    for (const env of [{}, { TUTELA_CONFIG: "config/tutela.json" }, { TUTELA_CONFIG: "config/tutela.mainnet.json" }]) {
      await checkConfigAtStart(env, stop);
    }
    expect(stop).not.toHaveBeenCalled();
  });
});
