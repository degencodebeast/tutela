import { describe, expect, it } from "vitest";
import { BORROW_CONSENT_TEXT, CONSENT_TEXT, REQUIRE_CONSENT } from "./consent";

describe("the two consent texts", () => {
  it("the guard setup text is unchanged, byte for byte", () => {
    expect(CONSENT_TEXT).toBe("I confirm I am not a US person, am eligible under my local law, and understand the guard sells part of my stock to repay my loan.");
  });
  it("the borrow text has only the two eligibility statements, no guard clause", () => {
    expect(BORROW_CONSENT_TEXT).toBe("I confirm I am not a US person and am eligible under my local law.");
    expect(BORROW_CONSENT_TEXT).not.toMatch(/guard|sells/);
  });
  it("the box stays required", () => {
    expect(REQUIRE_CONSENT).toBe(true);
  });
});
