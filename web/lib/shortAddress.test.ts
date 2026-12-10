import { describe, expect, it } from "vitest";
import { shortAddress } from "./shortAddress";

describe("shortAddress", () => {
  it("keeps the first six and last four characters", () => {
    expect(shortAddress("0x1234567890abcdef1234567890abcdef0000abcd")).toBe("0x1234...abcd");
  });
  it("leaves a value that is already short", () => {
    expect(shortAddress("0x1234")).toBe("0x1234");
  });
});
