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

/** The value of every custom property a block sets, with the space after a comma dropped so "minmax(0, 1fr)" equals "minmax(0,1fr)". */
function props(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/--([A-Za-z0-9]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.replace(/,\s+/g, ",").replace(/\s+/g, " ").trim();
  return out;
}

const one = "minmax(0,1fr)";
// The design's values for the layout tokens, per breakpoint. A token a breakpoint does not set keeps the value of the one below it
// (phone, then 720 px and up, then 1180 px and up), as the design's own object does.
const PHONE = { topCols: one, swW: "76px", swH: "108px", swJust: "flex-start", cols2: one, plateCols: `repeat(2,${one})`, recCols: `repeat(2,${one})`, vCols: one, h1: "28px", rB: "30px", rA: "44px", rFieldCols: one, rowCols: one };
const TABLET = { topCols: `${one} 230px`, swW: "84px", swH: "132px", swJust: "center", cols2: one, plateCols: `repeat(3,${one})`, recCols: `repeat(3,${one})`, vCols: `220px ${one}`, h1: "34px", rB: "36px", rA: "56px", rFieldCols: `repeat(2,${one})`, rowCols: `120px minmax(0,2.2fr) minmax(0,1.3fr) minmax(0,1.3fr)` };
const DESKTOP = { topCols: `${one} 340px`, swW: "96px", swH: "168px", swJust: "center", cols2: "minmax(0,5fr) minmax(0,6fr)", plateCols: `repeat(5,${one})`, recCols: `170px 150px repeat(4,${one})`, vCols: `300px ${one}`, h1: "40px", rB: "40px", rA: "64px", rFieldCols: `repeat(2,${one})`, rowCols: `200px minmax(0,2fr) minmax(0,1fr) minmax(0,1fr)` };

describe("layout tokens", () => {
  const phone = props(block(".tutela {\n  --bg"));
  const tablet = { ...phone, ...props(block("@media (min-width: 720px)")) };
  const desktop = { ...tablet, ...props(block("@media (min-width: 1180px)")) };
  for (const [name, got, want] of [["phone", phone, PHONE], ["720 px and up", tablet, TABLET], ["1180 px and up", desktop, DESKTOP]] as const) {
    it(`has the design's value of every layout token at ${name}`, () => {
      for (const [token, value] of Object.entries(want)) expect(got[token], `--${token} at ${name}`).toBe(value);
    });
  }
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
  it("keeps room for the bar at the end of the page and scrolls focused fields clear of it", () => {
    expect(block("@media (max-width: 719.98px) {\n  .t-pin")).toContain(".t-main:has(.t-pin) { --pinH: 112px; padding-bottom: calc(var(--pinH) + 16px); }");
    expect(block("@media (max-width: 719.98px) {\n  .t-pin")).toContain("html:has(.t-pin) { scroll-padding-bottom: calc(112px + 16px); }");
  });
});
