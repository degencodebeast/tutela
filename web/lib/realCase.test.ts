import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REAL_CASE, realCaseFields, realCaseLink, realCaseSentences } from "./realCase";

// The one real liquidation the start page, the Verify page, the README and the demo narration share. Every one of them
// reads web/lib/realCase.ts; these tests keep the README figures and the narration file equal to it.

const repo = path.join(import.meta.dirname, "..", "..");
const read = (...parts: string[]) => readFileSync(path.join(repo, ...parts), "utf8");
const ADDRESS = /\b0x[0-9a-fA-F]{40}\b/;

describe("the real case facts", () => {
  it("holds each fact as the transaction and the replay give it", () => {
    expect(REAL_CASE).toEqual({
      date: "2026-11-20",
      time: "13:22 UTC",
      stock: "AAPLc",
      debtRepaid: "1,344.44",
      bonus: "66.54",
      bonusPercent: "4.95",
      guardCost: "4.29",
      guardCostWorst: "37.23",
      trigger: "1.15",
      txUrl: "https://basescan.org/tx/0xd021272e0dc66329c612ba8d0de7ef5ae77c60a8df0ce625302341d23a2a1058",
    });
  });

  it("links the transaction only, and names no account", () => {
    expect(realCaseLink()).toEqual({ label: "See the liquidation on Basescan", href: REAL_CASE.txUrl });
    const all = [...realCaseSentences(), JSON.stringify(realCaseFields()), JSON.stringify(REAL_CASE), read("web", "lib", "realCase.ts")].join("\n");
    expect(all).not.toMatch(ADDRESS);
    const links = (all.match(/https?:\/\/[^\s"')]+/g) ?? []).filter((u) => u !== REAL_CASE.txUrl);
    expect(links, "no link but the transaction").toEqual([]);
  });

  it("calls the guard figures an estimate, never a promise, and invents no figure", () => {
    const text = realCaseSentences().join(" ");
    expect(text).toMatch(/We estimate .* This is an estimate, not a promise\./);
    for (const bad of ["guarantee", "promise to", "will save", "always", "never fail"]) expect(text.toLowerCase(), bad).not.toContain(bad);
    const figures = text.match(/\d[\d,]*(?:\.\d+)?(?:-\d{2}-\d{2}|:\d{2})?/g) ?? [];
    const allowed = new Set(["2026-11-20", "13:22", "1,344.44", "66.54", "4.95", "1.15", "4.29", "37.23"]);
    for (const f of figures) expect(allowed.has(f), `an unlisted figure ${f}`).toBe(true);
  });

  it("gives the fields in plain pairs the pages show", () => {
    expect(realCaseFields()).toEqual([
      ["When", "2026-11-20, 13:22 UTC"],
      ["Stock", "AAPLc"],
      ["Debt repaid", "1,344.44 USDC"],
      ["Stock above the debt", "about 66.54 USD (4.95%)"],
      ["Replay estimate: cost of a guard", "about 4.29 USD"],
      ["Replay estimate: worst case", "37.23 USD"],
    ]);
  });

  it("holds no private name, question id or em dash", () => {
    const all = [...realCaseSentences(), JSON.stringify(realCaseFields())].join("\n");
    expect(all).not.toMatch(/—|\bQ\d{2}\b|\/Users\/|loss-avoided|research|workspace/i);
  });
});

describe("the real case names its own replay", () => {
  it("says it is a replay of past prices, so it is not mistaken for the test run", () => {
    expect(realCaseSentences().join(" ")).toContain("In our replay of past prices, the loan was already below a 1.15 trigger at least one day earlier.");
    expect(realCaseSentences().join(" ")).toContain("This loan didn't use Tutela. We estimate a guard would have cost about 4.29 USD, and 37.23 USD at worst. This is an estimate, not a promise.");
  });
});

describe("the README", () => {
  const readme = read("README.md");
  const problem = readme.slice(readme.indexOf("\n## The problem\n"), readme.indexOf("\n## How Tutela solves it\n"));
  it("has a problem section before the solution", () => {
    expect(readme.indexOf("\n## The problem\n")).toBeGreaterThan(0);
    expect(readme.indexOf("\n## How Tutela solves it\n")).toBeGreaterThan(readme.indexOf("\n## The problem\n"));
  });
  it("names the real case in the problem section, with the module's figures", () => {
    expect(problem).toContain(
      `On ${REAL_CASE.date}, one ${REAL_CASE.stock} loan lost about $${REAL_CASE.bonus} in stock above $${REAL_CASE.debtRepaid} of repaid debt after sitting below a ${REAL_CASE.trigger} trigger at least one day earlier.`,
    );
  });
  it("gives the replay estimate of the real case with the module's figures, as an estimate", () => {
    const line = read("README.md").split("\n").find((l) => l.startsWith(`- **Single-loan example, ${REAL_CASE.date}.**`)) ?? "";
    expect(line).toContain(`An ${REAL_CASE.stock} loan lost about $${REAL_CASE.bonus} above $${REAL_CASE.debtRepaid} of repaid debt, ${REAL_CASE.bonusPercent}%`);
    expect(line).toContain(`below ${REAL_CASE.trigger} at least one day earlier`);
    expect(line).toContain(`a guard cost of about $${REAL_CASE.guardCost}, or $${REAL_CASE.guardCostWorst} at worst. This is an estimate, not a promise.`);
  });
  it("names no account next to it", () => {
    expect(problem).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });
});

describe("the demo narration", () => {
  const timeline = JSON.parse(read("docs", "demo", "narration.json")) as { fixedNumbers: string[]; beats: { n: number; mode: string; spoken: string[] }[] };
  const said = timeline.beats.flatMap((b) => b.spoken).join(" ");
  const plain = (s: string) => s.replace(/,/g, "");

  it("says the real case in one fork beat, with each figure from the module", () => {
    const beat = timeline.beats.filter((b) => b.spoken.join(" ").includes(plain(REAL_CASE.debtRepaid)));
    expect(beat.map((b) => b.n)).toEqual([2]);
    for (const f of [REAL_CASE.date, plain(REAL_CASE.debtRepaid), REAL_CASE.bonus, REAL_CASE.guardCost]) expect(said, f).toContain(f);
  });
  it("lists those figures as fixed numbers, and calls the cost a replay estimate", () => {
    for (const f of [plain(REAL_CASE.debtRepaid), REAL_CASE.bonus, REAL_CASE.guardCost]) expect(timeline.fixedNumbers, f).toContain(f);
    expect(said).toMatch(/replay estimate/i);
    expect(said).toContain("real loan");
  });
  it("names no account", () => {
    expect(said).not.toMatch(ADDRESS);
  });
});
