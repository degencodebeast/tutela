import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { guardCompare } from "./guardCompare";
import { figure } from "./demoFigures";

const repo = path.join(import.meta.dirname, "..", "..");
const read = (...p: string[]) => JSON.parse(readFileSync(path.join(repo, ...p), "utf8"));
const narration = read("docs", "demo", "narration.json");
const runs = read("docs", "demo", "runs.json");

type Num = { text: string; run?: string; key?: string; source: string };
const allNumbers: Num[] = narration.beats.flatMap((b: { numbers: Num[] }) => b.numbers);
const find = (key: string): Num => {
  const n = allNumbers.find((x) => x.key === key);
  if (!n) throw new Error(`no narration number ${key}`);
  return n;
};

describe("guard compare", () => {
  it("takes both health factors from one recorded run", () => {
    const withGuard = find("guardHfAfterSecondFall");
    const without = find("noGuardHfAfterSecondFall");
    expect(withGuard.source).toBe("run");
    expect(without.source).toBe("run");
    expect(withGuard.run).toBe(without.run);
    const view = guardCompare();
    expect(view.run).toBe(withGuard.run);
  });
  it("shows the spoken figures, cut with the page formatter, from the run's raw values", () => {
    const view = guardCompare();
    const raw = runs.sources[view.run].raw;
    expect(view.withGuard.hf).toBe(figure("hf", raw.guardHfAfterSecondFall));
    expect(view.withoutGuard.hf).toBe(figure("hf", raw.noGuardHfAfterSecondFall));
    expect(view.withGuard.hf).toBe(find("guardHfAfterSecondFall").text);
    expect(view.withoutGuard.hf).toBe(find("noGuardHfAfterSecondFall").text);
    expect(view.withGuard.hf).toBe("1.06");
    expect(view.withoutGuard.hf).toBe("0.93");
  });
  it("names the liquidation from the run's recorded liquidation transaction", () => {
    const view = guardCompare();
    expect(runs.sources[view.run].values.liquidationTx).toMatch(/^0x[0-9a-f]{64}$/);
    expect(view.withoutGuard.liquidated).toBe(true);
    expect(view.withGuard.liquidated).toBe(false);
  });
  it("derives the outcome from the raw health factor", () => {
    const view = guardCompare();
    expect(view.withGuard.liquidated).toBe(false);
    expect(view.withoutGuard.liquidated).toBe(true);
  });
  it("labels the run with the fork label, block and date of its source", () => {
    const view = guardCompare();
    const src = runs.sources[view.run];
    expect(view.block).toBe(src.block);
    expect(view.date).toBe(src.date);
    expect(view.forkLabel).toBe(narration.forkTag);
  });
  it("keeps the line that the guard cannot save every loan", () => {
    expect(guardCompare().limit).toBe("The guard cannot save every loan: a fast fall can still win, and the risk list says when.");
  });
});
