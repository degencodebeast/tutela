import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { controlPoints, footerLinks, GITHUB_URL, replayFigures, STOCKS, US_LINE, X_URL } from "./landing";
import { guardLimits } from "./termsConfig";

const repo = path.join(import.meta.dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(repo, ...p), "utf8");

describe("replayFigures", () => {
  const runs = (a: string, b: string) => ({ sources: { x: { kind: "run", values: {}, raw: { noGuardHfAfterSecondFall: a, guardHfAfterSecondFall: b } } } });
  it("cuts both health factors to two decimals, from the recorded run", () => {
    expect(replayFigures(runs("939249587910840892", "1068172561972237218"))).toEqual({ withoutGuard: "0.93", withGuard: "1.06" });
  });
  it("follows the data: other raw values give other figures", () => {
    expect(replayFigures(runs("870000000000000000", "1234000000000000000"))).toEqual({ withoutGuard: "0.87", withGuard: "1.23" });
  });
  it("gives nothing when a value is missing or not a number", () => {
    expect(replayFigures({})).toBeNull();
    expect(replayFigures(runs("abc", "1"))).toBeNull();
    expect(replayFigures({ sources: { x: { raw: { guardHfAfterSecondFall: "1068172561972237218" } } } })).toBeNull();
  });
  it("the committed recording gives the two figures the demo narration speaks", () => {
    const rec = JSON.parse(read("docs", "demo", "runs.json"));
    expect(replayFigures(rec)).toEqual({ withoutGuard: "0.93", withGuard: "1.06" });
    expect(read("docs", "demo", "narration.json")).toContain('"text": "0.93"');
  });
});

describe("the claims", () => {
  it("lists the eight stocks the backend and the Terms steps name", () => {
    expect(STOCKS).toHaveLength(8);
    const go = read("backend", "internal", "loan", "positions.go");
    for (const s of STOCKS) expect(go).toContain(`"${s}"`);
    const terms = read("web", "lib", "staticPages.ts");
    for (const s of STOCKS) expect(terms).toContain(`"${s}"`);
  });
  it("takes the percentages from the guard limits file, which the contract constants match", () => {
    const text = controlPoints(guardLimits()).join(" ");
    expect(text).toContain("2.5%");
    expect(text).toContain("0.1%");
    expect(text).toContain("up to 2%");
    const sol = read("contracts", "src", "TutelaGuard.sol");
    expect(sol).toMatch(/FEE_BPS = 10;/);
    expect(sol).toMatch(/TIP_MAX_BPS = 200;/);
    expect(sol).toMatch(/BAND_CEILING_BPS = 250;/);
    expect(controlPoints({ bandCeilingBps: 300, feeBps: 20, tipMaxBps: 150 }).join(" ")).toMatch(/3%.*0\.2%.*1\.5%/);
  });
  it("names the true closed regions, not only the United States", () => {
    expect(US_LINE).toContain("United States");
    expect(US_LINE).toMatch(/sanction/i);
  });
});

describe("footerLinks", () => {
  it("has Docs, Terms and X, and no GitHub link while the address is empty", () => {
    expect(GITHUB_URL).toBe("");
    const links = footerLinks("");
    expect(links.map((l) => l.label)).toEqual(["Docs", "Terms", "X"]);
    expect(links.find((l) => l.label === "X")?.href).toBe("https://x.com/use_tutela");
    expect(X_URL).toBe("https://x.com/use_tutela");
  });
  it("shows GitHub when an https address is set, and never for another value", () => {
    expect(footerLinks("https://github.com/example/repo").map((l) => l.label)).toEqual(["Docs", "Terms", "GitHub", "X"]);
    expect(footerLinks("http://github.com/x").map((l) => l.label)).toEqual(["Docs", "Terms", "X"]);
    expect(footerLinks("#").map((l) => l.label)).toEqual(["Docs", "Terms", "X"]);
  });
});
