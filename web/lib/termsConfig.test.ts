import { afterEach, describe, expect, it } from "vitest";
import { basescanUrlFor, parseLimits, readTermsInput } from "./termsConfig";

const GUARD = "0x2222222222222222222222222222222222222222";
const savedConfig = process.env.TUTELA_CONFIG;
afterEach(() => {
  if (savedConfig === undefined) delete process.env.TUTELA_CONFIG;
  else process.env.TUTELA_CONFIG = savedConfig;
});

describe("basescanUrlFor", () => {
  it("links the address page when mode is mainnet and the deployment has a guard address", () => {
    expect(basescanUrlFor({ mode: "mainnet" }, { guard: GUARD })).toBe(`https://basescan.org/address/${GUARD}`);
  });
  it("links basescan.org while no mainnet guard address exists", () => {
    expect(basescanUrlFor({ mode: "mainnet" }, undefined)).toBe("https://basescan.org");
    expect(basescanUrlFor({ mode: "mainnet" }, {})).toBe("https://basescan.org");
  });
  it("does not link a fork address", () => {
    expect(basescanUrlFor({ mode: "fork" }, { guard: GUARD })).toBe("https://basescan.org");
  });
  it("does not put a malformed guard value in the link", () => {
    for (const guard of ['0x"><script>', "0x1234", GUARD + "0"]) {
      expect(basescanUrlFor({ mode: "mainnet" }, { guard })).toBe("https://basescan.org");
    }
  });
});

describe("parseLimits", () => {
  it("reads the three numbers", () => {
    expect(parseLimits({ bandCeilingBps: 111, feeBps: 22, tipMaxBps: 333 })).toEqual({ bandCeilingBps: 111, feeBps: 22, tipMaxBps: 333 });
  });
  it("refuses a limits file that is not three whole numbers", () => {
    for (const limits of [{ bandCeilingBps: 250, feeBps: 10 }, { bandCeilingBps: "250", feeBps: 10, tipMaxBps: 200 }, { bandCeilingBps: 2.5, feeBps: 10, tipMaxBps: 200 }]) {
      expect(() => parseLimits(limits)).toThrow();
    }
  });
});

describe("readTermsInput", () => {
  it("reads the real limits file, imported by the build", async () => {
    expect((await readTermsInput({})).limits).toEqual({ bandCeilingBps: 250, feeBps: 10, tipMaxBps: 200 });
  });
  it("follows TUTELA_CONFIG for both values, and stops on a value outside the fixed list", async () => {
    expect((await readTermsInput({ TUTELA_CONFIG: "config/tutela.mainnet.json" })).basescanUrl).toBe("https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493");
    expect((await readTermsInput({ TUTELA_CONFIG: "config/tutela.json" })).basescanUrl).toBe("https://basescan.org");
    await expect(readTermsInput({ TUTELA_CONFIG: "config/other.json" })).rejects.toThrow("TUTELA_CONFIG must be one of");
    await expect(readTermsInput({ TUTELA_CONFIG: "" })).rejects.toThrow("set but empty");
  });
});
