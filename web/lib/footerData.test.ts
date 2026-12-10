import { describe, expect, it } from "vitest";
import * as landing from "./landing";
import * as data from "./footerData";

describe("footerData", () => {
  it("is the one source the start page re-exports", () => {
    expect(landing.footerLinks).toBe(data.footerLinks);
    expect(landing.US_LINE).toBe(data.US_LINE);
    expect(landing.X_URL).toBe(data.X_URL);
    expect(landing.GITHUB_URL).toBe(data.GITHUB_URL);
  });
});
