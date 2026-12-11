import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AFTER_TARGET_WAIT,
  GUARD_LIMIT_HIGHER,
  GUARD_LIMIT_LOW,
  LARGE_LOAN_STEPS,
  NO_SETTING_REMOVES_RISK,
  RISK_TERMS_SUMMARY,
  TARGET_BLACK_AT,
  TARGET_HIGHER,
  TARGET_LOWER,
  TRIGGER_BLACK_AT,
  TRIGGER_HIGHER,
  TRIGGER_LOWER,
  TRIGGER_RED_AT,
  inkShare,
  riskFill,
  riskValueText,
  triggerNote,
} from "./riskNotes";

describe("the risk words, each in one place", () => {
  it("names both ends of each slider", () => {
    expect(TRIGGER_LOWER).toBe("Steps in later. More risk of liquidation.");
    expect(TRIGGER_HIGHER).toBe("Steps in sooner. May sell after a small fall.");
    expect(TARGET_LOWER).toBe("Sells less. Leaves less room if the price keeps falling.");
    expect(TARGET_HIGHER).toBe("Sells more. Leaves more room if the price keeps falling.");
    expect(GUARD_LIMIT_LOW).toBe("A low limit may not be enough to save your loan.");
  });
  it("holds the lines under the table", () => {
    expect(RISK_TERMS_SUMMARY).toBe("What do these mean?");
    expect(AFTER_TARGET_WAIT).toBe("After the guard brings a loan back to its target, it waits 15 minutes before it can act again.");
    expect(LARGE_LOAN_STEPS).toBe("A large loan may need more than one step-in.");
    expect(NO_SETTING_REMOVES_RISK).toBe("No setting removes all risk.");
  });
  it("never calls a setting safe, recommended or best", () => {
    for (const s of [TRIGGER_LOWER, TRIGGER_HIGHER, TARGET_LOWER, TARGET_HIGHER, GUARD_LIMIT_LOW, GUARD_LIMIT_HIGHER, AFTER_TARGET_WAIT, LARGE_LOAN_STEPS, NO_SETTING_REMOVES_RISK, triggerNote(118, "1.30")]) {
      expect(s).not.toMatch(/\b(safe|recommended|best|will)\b/i);
    }
  });
});

describe("the trigger note: facts only, and it follows the trigger", () => {
  it("gives the distance from liquidation and from the health factor now", () => {
    expect(triggerNote(118, "1.30")).toBe("1.18 is 0.18 above liquidation at 1.00 and 0.12 below your health factor now, 1.30.");
    expect(triggerNote(113, "1.40")).toBe("1.13 is 0.13 above liquidation at 1.00 and 0.27 below your health factor now, 1.40.");
  });
  it("says when the health factor is already under or at the trigger", () => {
    expect(triggerNote(125, "1.20")).toBe("1.25 is 0.25 above liquidation at 1.00 and 0.05 above your health factor now, 1.20.");
    expect(triggerNote(120, "1.20")).toBe("1.20 is 0.20 above liquidation at 1.00 and equal to your health factor now.");
  });
  it("gives only the distance from liquidation when the health factor is not known", () => {
    expect(triggerNote(115, null)).toBe("1.15 is 0.15 above liquidation at 1.00.");
  });
});

describe("the slider colour shows liquidation risk only", () => {
  it("goes from red at the riskier end to black, with no steps", () => {
    expect(TRIGGER_RED_AT).toBe(112);
    expect(TRIGGER_BLACK_AT).toBe(135);
    expect(TARGET_BLACK_AT).toBe(160);
    expect(inkShare(112, 112, 135)).toBe(0);
    expect(inkShare(100, 112, 135)).toBe(0);
    expect(inkShare(135, 112, 135)).toBe(1);
    expect(inkShare(150, 112, 135)).toBe(1);
    expect(inkShare(123.5, 112, 135)).toBeCloseTo(0.5, 10);
    const steps = Array.from({ length: 24 }, (_, i) => inkShare(112 + i, 112, 135));
    for (let i = 1; i < steps.length; i++) expect(steps[i]! - steps[i - 1]!).toBeCloseTo(1 / 23, 10);
  });
  it("mixes the red token into the ink token, so dark mode uses the light ink", () => {
    expect(riskFill(0.25)).toBe("color-mix(in srgb, var(--ink) 25%, var(--danger))");
  });
  it("tells a screen reader which end the value is closer to", () => {
    expect(riskValueText(118, 112, 135)).toBe("1.18, closer to the higher liquidation risk end");
    expect(riskValueText(130, 112, 135)).toBe("1.30, closer to the lower liquidation risk end");
  });
});

// The colour test reads the real tokens, so a token change cannot pass unseen.
const css = readFileSync(path.join(__dirname, "../app/design.css"), "utf8");
function token(name: string): [string, string] {
  const m = css.match(new RegExp(`--${name}: light-dark\\((#[0-9A-Fa-f]{6}), (#[0-9A-Fa-f]{6})\\)`));
  if (!m) throw new Error(`no token ${name}`);
  return [m[1]!, m[2]!];
}
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
const contrast = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};
// color-mix(in srgb, ink s, danger): a straight line in gamma-encoded sRGB.
const mix = (ink: number[], red: number[], s: number) => ink.map((c, i) => c * s + red[i]! * (1 - s));

describe("the slider colour keeps 3:1 against the track and the page, in both themes", () => {
  for (const [theme, at] of [["light", 0], ["dark", 1]] as const) {
    it(theme, () => {
      const ink = rgb(token("ink")[at]);
      const red = rgb(token("danger")[at]);
      const track = rgb(token("line")[at]);
      const page = rgb(token("bg")[at]);
      for (let i = 0; i <= 10; i++) {
        const fill = mix(ink, red, i / 10);
        expect(contrast(fill, track), `${theme} ${i / 10} track`).toBeGreaterThanOrEqual(3);
        expect(contrast(fill, page), `${theme} ${i / 10} page`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
