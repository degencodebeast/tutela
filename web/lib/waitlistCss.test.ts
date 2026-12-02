import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("start page waitlist wrapper", () => {
  it("keeps the tokens but paints no background, so no dark block shows on the light start page", () => {
    const css = readFileSync(path.join(import.meta.dirname, "../app/design.css"), "utf8");
    const rule = css.match(/\.tutela\.t-inline\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/background:\s*transparent/);
  });
});
