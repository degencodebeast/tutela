import { describe, expect, it } from "vitest";
import * as landing from "./landing";
import * as data from "./footerData";

describe("footerData", () => {
  it("lists Docs, Terms, X in that order, Docs pointing at /docs, and GitHub between Terms and X only for an https address", () => {
    expect(data.footerLinks("").map((l) => [l.label, l.href])).toEqual([["Docs", "/docs"], ["Terms", "/terms"], ["X", data.X_URL]]);
    expect(data.footerLinks("https://github.com/example/repo").map((l) => l.label)).toEqual(["Docs", "Terms", "GitHub", "X"]);
  });
  it("is the one source the start page re-exports", () => {
    expect(landing.footerLinks).toBe(data.footerLinks);
    expect(landing.US_LINE).toBe(data.US_LINE);
    expect(landing.X_URL).toBe(data.X_URL);
    expect(landing.GITHUB_URL).toBe(data.GITHUB_URL);
  });
});
