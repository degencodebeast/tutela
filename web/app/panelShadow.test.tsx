import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${__dirname}/design.css`, "utf8");
const rule = (sel: string) => css.match(new RegExp(`^${sel.replace(/[.]/g, "\\.")} \\{[^}]*\\}`, "m"))?.[0] ?? "";

// A shadowed panel throws its shadow below its own box. A line placed straight after it must start below the shadow: the panel keeps a bottom margin
// at least as big as its shadow (the live fault: a line right under the grey panel had its top half covered).
describe("a panel with a thick shadow leaves room for it", () => {
  for (const sel of [".t-panel", ".t-rcard"]) {
    it(`${sel} has a bottom margin at least as big as its shadow`, () => {
      const r = rule(sel);
      const shadow = Number(/box-shadow: 0 (\d+)px 0/.exec(r)?.[1]);
      const margin = Number(/margin-bottom: (\d+)px/.exec(r)?.[1] ?? /margin: [^;]*?(?:\d+px) (?:\d+px) (\d+)px/.exec(r)?.[1]);
      expect(shadow, `${sel} shadow`).toBeGreaterThan(0);
      expect(margin, `${sel} bottom margin`).toBeGreaterThanOrEqual(shadow);
    });
  }
});
