import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(import.meta.dirname, "design.css"), "utf8");

/** The text of the first block that opens with `selector` (a media query or a rule). */
function block(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) return "";
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  return "";
}

const LAYOUT_TOKENS = ["topCols", "swW", "swH", "swJust", "cols2", "plateCols", "recCols", "vCols", "h1", "rB", "rA", "rFieldCols"];

describe("layout tokens", () => {
  for (const [name, selector] of [
    ["phone", ".tutela {\n  --bg"],
    ["tablet", "@media (min-width: 720px)"],
    ["desktop", "@media (min-width: 1180px)"],
  ] as const) {
    it(`sets every layout token for ${name}`, () => {
      const b = block(selector);
      for (const t of LAYOUT_TOKENS) expect(b, `--${t} for ${name}`).toContain(`--${t}:`);
    });
  }
  it("gives the row grid four tracks on tablet and desktop", () => {
    expect(block("@media (min-width: 720px)")).toContain("--rowCols: 120px minmax(0, 2.2fr) minmax(0, 1.3fr) minmax(0, 1.3fr)");
    expect(block("@media (min-width: 1180px)")).toContain("--rowCols: 200px minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr)");
  });
  it("uses the design's values for the switch and the top grid", () => {
    expect(block("@media (min-width: 1180px)")).toContain("--topCols: minmax(0, 1fr) 340px");
    expect(block("@media (min-width: 1180px)")).toContain("--swH: 168px");
    expect(block("@media (min-width: 720px)")).toContain("--topCols: minmax(0, 1fr) 230px");
  });
});

describe("phone loan page", () => {
  it("sets the spacing overrides below 720 px", () => {
    const b = block("@media (max-width: 719.98px) {\n  .tutela.t-loan");
    for (const v of ["--top: 10px", "--lgap: 8px", "--secTop: 12px", "--stepGap: 10px", "--banTop: 12px", "--banGap: 8px"]) expect(b).toContain(v);
  });
  it("pins the start button to the bottom edge below 720 px", () => {
    const b = block("@media (max-width: 719.98px) {\n  .t-pin");
    expect(b).toContain("position: fixed");
    expect(b).toContain("bottom: 0");
  });
});
