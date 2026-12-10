import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(__dirname, "design.css"), "utf8");

describe("fonts", () => {
  it("loads both families from font files that are in the repository", () => {
    for (const m of css.matchAll(/url\('\/fonts\/([^']+)'\)/g)) expect(existsSync(path.join(__dirname, "..", "public", "fonts", m[1] ?? ""))).toBe(true);
    expect(css).toContain("font-family: 'Overpass Mono'");
  });
  it("sets code, pre, kbd and samp in the code font on every themed page, not the browser's monospace", () => {
    expect(css).toMatch(/\.tutela code, \.tutela kbd, \.tutela pre, \.tutela samp \{ font-family: "Overpass Mono", ui-monospace, monospace; \}/);
  });
});
