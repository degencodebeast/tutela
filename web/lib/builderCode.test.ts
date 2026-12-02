import { describe, expect, it } from "vitest";
import { concatHex } from "viem";
import { builderCodeSuffix, endsWithSuffix } from "./builderCode";

// ERC-8021 schema 0: ascii codes, one length byte, schema id 0x00, then the 16-byte marker. Written out by hand.
const MARKER = "80218021802180218021802180218021";
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");

describe("builderCodeSuffix", () => {
  it("is the codes, their byte length, schema id 0 and the marker", () => {
    expect(builderCodeSuffix("bc_tutela_test")).toBe(`0x${ascii("bc_tutela_test")}0e00${MARKER}`);
  });
  it("changes with the code in the shared config, never a constant", () => {
    expect(builderCodeSuffix("bc_other")).toBe(`0x${ascii("bc_other")}0800${MARKER}`);
  });
  it("refuses an empty code or a code that is not plain ascii", () => {
    expect(() => builderCodeSuffix("")).toThrow();
    expect(() => builderCodeSuffix("bc_é")).toThrow();
    expect(() => builderCodeSuffix("a,b")).toThrow();
  });
});

describe("endsWithSuffix", () => {
  const suffix = builderCodeSuffix("bc_tutela_test");
  it("is true for calldata that ends with the suffix, whatever the case", () => {
    expect(endsWithSuffix(concatHex(["0xdeadbeef", suffix]), suffix)).toBe(true);
    expect(endsWithSuffix(concatHex(["0xdeadbeef", suffix]).toUpperCase().replace("0X", "0x") as `0x${string}`, suffix)).toBe(true);
  });
  it("is false for calldata without it", () => {
    expect(endsWithSuffix("0xdeadbeef", suffix)).toBe(false);
  });
});
