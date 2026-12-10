import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ForkLabel } from "../app/ForkLabel";
import { figure, type FigureKind } from "./demoFigures";

// The demo narration timeline (docs/demo/narration.json) is checked against its sources, never against a copy:
// the beat order against the demo contract, the labels against the page code and the staging spec, the fork tag against the
// shared config, and every number against the recorded drill (docs/drill/drill.json) or a named staging run.

const repo = path.join(import.meta.dirname, "..", "..");
const read = (...parts: string[]) => readFileSync(path.join(repo, ...parts), "utf8");

type Num = {
  name: string;
  text: string;
  source: "drill" | "run";
  spoken?: boolean;
  drill?: { path: string; figure?: FigureKind; raw?: boolean };
  run?: string;
  key?: string;
  figure?: FigureKind;
};
type Recorded = { source: "drill" | "run"; run?: string; date: string };
type Beat = { n: number; name: string; mode: "fork" | "mainnet"; label: string; startSeconds?: number; recorded: Recorded[]; spoken: string[]; numbers: Num[]; pending?: string; extra?: boolean; durationSeconds?: number; caption?: string; compares?: { text: string; falls: number }[] };
type Source = { kind: "drill" | "run"; command?: string; file?: string; block: number; date: string; values?: Record<string, string>; raw?: Record<string, string> };
type Timeline = {
  forkTag: string;
  forkBlock: number;
  totalSeconds: number;
  fixedNumbers: string[];
  beats: Beat[];
};

const timeline: Timeline = JSON.parse(read("docs", "demo", "narration.json"));
const drill = JSON.parse(read("docs", "drill", "drill.json"));
const recorded: { sources: Record<string, Source> } = JSON.parse(read("docs", "demo", "runs.json"));

// The demo contract order (spec, demo contract row), as the names the beats carry.
const ORDER = ["health", "setup", "protect", "liquidation", "borrow", "stranger", "mainnet-receipt", "repay-withdraw"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === ".next" ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [full] : [];
  });
}

// The texts a file renders or compares: string literals, template text with no holes, and JSX text (split where a { } hole sits).
// Comments are not in the syntax tree, so a label in a comment is never found. A label counts only when it equals one whole text.
function renderedTexts(source: string, file = "x.tsx"): string[] {
  const out: string[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    else if (ts.isJsxText(n)) out.push(n.text.replace(/\s+/g, " ").trim());
    ts.forEachChild(n, visit);
  };
  visit(tree);
  return out.filter((t) => t !== "");
}
const textsOf = (files: string[]) => new Set(files.flatMap((f) => renderedTexts(readFileSync(f, "utf8"), f)));
const hasWholeLabel = (texts: Set<string>, label: string) => texts.has(label);
const pageTexts = textsOf([...sourceFiles(path.join(repo, "web", "app")), ...sourceFiles(path.join(repo, "web", "lib"))]);
const specTexts = textsOf([path.join(repo, "web", "rehearsal", "demo.spec.ts")]);
const pageSource = [...sourceFiles(path.join(repo, "web", "app")), ...sourceFiles(path.join(repo, "web", "lib"))].map((f) => readFileSync(f, "utf8")).join("\n");
const specSource = read("web", "rehearsal", "demo.spec.ts");

function drillValue(p: string): string {
  const v = p.split(".").reduce<unknown>((acc, k) => (acc as Record<string, unknown>)[k], drill);
  return String(v);
}
// A spoken figure is what the page shows, derived from the recorded raw value with the page's own formatter (web/lib/demoFigures.ts).
function fromDrill(d: NonNullable<Num["drill"]>): string {
  const v = drillValue(d.path);
  return d.raw ? v : figure(d.figure!, v);
}

// NARRATION_RUN names the staging run to check against (default: each number's own committed run).
const runOf = (n: Num) => process.env.NARRATION_RUN ?? n.run ?? "";

const tokens = (s: string) => s.match(/0x[0-9a-fA-F]+|\d+(?:[.-]\d+)*/g) ?? [];

describe("narration timeline", () => {
  it("has 8 beats in the demo contract order, numbered 1 to 8, then the extra scene after them", () => {
    expect(timeline.beats.slice(0, 8).map((b) => b.name)).toEqual(ORDER);
    expect(timeline.beats.slice(0, 8).map((b) => b.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(timeline.beats.slice(0, 8).every((b) => !b.extra), "the 8 main beats are not extras").toBe(true);
    expect(timeline.beats.slice(8).map((b) => [b.n, b.name, b.extra])).toEqual([[9, "frozen-market", true]]);
  });

  it("marks beats 7 and 8 as mainnet and the other six as fork; the extra scene is a fork scene", () => {
    expect(timeline.beats.map((b) => b.mode)).toEqual(["fork", "fork", "fork", "fork", "fork", "fork", "mainnet", "mainnet", "fork"]);
  });

  it("starts each beat later than the one before, inside the video length, at a speakable pace", () => {
    const mainBeats = timeline.beats.slice(0, 8);
    const starts = mainBeats.map((b) => b.startSeconds!);
    expect(starts[0]).toBe(0);
    starts.forEach((s, i) => i > 0 && expect(s, `beat ${i + 1} starts after beat ${i}`).toBeGreaterThan(starts[i - 1]!));
    expect(timeline.totalSeconds).toBeGreaterThan(starts[7]!);
    expect(timeline.totalSeconds).toBeLessThanOrEqual(180);
    mainBeats.forEach((b, i) => {
      const end = starts[i + 1] ?? timeline.totalSeconds;
      const words = b.spoken.join(" ").split(/\s+/).length;
      expect(words / (end - b.startSeconds!), `beat ${b.n} is about ${words} words in ${end - b.startSeconds!} s`).toBeLessThan(3);
    });
    for (const b of timeline.beats.filter((x) => x.extra)) {
      expect(b.startSeconds, "an extra scene has no start inside the 180 s video").toBeUndefined();
      expect(b.durationSeconds, `beat ${b.n} has its own length`).toBeGreaterThan(0);
      expect(b.spoken.join(" ").split(/\s+/).length / b.durationSeconds!, `beat ${b.n} pace`).toBeLessThan(3);
    }
  });

  it("finds a label only as one whole rendered text, never in a comment or inside a longer text", () => {
    const sample = `// Liquidated, Guard on
      export const A = "Guard on and more";
      export const B = "Guard on";
      export const C = () => (<h2>Receipt: protect run by {x}, block {y}</h2>);
      export const D = () => (<small>Liquidation price</small>);`;
    const texts = new Set(renderedTexts(sample));
    expect(hasWholeLabel(texts, "Guard on")).toBe(true);
    expect(hasWholeLabel(texts, "Receipt: protect run by")).toBe(true);
    expect(hasWholeLabel(texts, "Liquidation price")).toBe(true);
    expect(hasWholeLabel(texts, "Liquidated"), "a label in a comment is not found").toBe(false);
    expect(hasWholeLabel(texts, "Guard"), "a part of a longer text is not found").toBe(false);
    expect(hasWholeLabel(texts, "Liquidat")).toBe(false);
  });

  it("does not find a part of a label in the page code: Liquidat and Guard fail", () => {
    for (const part of ["Liquidat", "Guard", "protect by", "Liquidation"]) expect(hasWholeLabel(pageTexts, part), part).toBe(false);
  });

  it("gives each beat the whole label the page renders", () => {
    for (const b of timeline.beats) expect(hasWholeLabel(pageTexts, b.label), `beat ${b.n} label "${b.label}" is one whole text in web/app or web/lib`).toBe(true);
  });

  it("shows the extra scene's caption in the staging spec and never in the page text", () => {
    const extra = timeline.beats.find((b) => b.extra)!;
    expect(hasWholeLabel(specTexts, extra.caption!), "the caption is one whole text in demo.spec.ts").toBe(true);
    expect(extra.spoken.join(" "), "the scene says the same plain line, as the caption").toContain("Aave refused the stock back");
    expect([...pageTexts].filter((t) => /frozen/i.test(t)), "no page text says frozen").toEqual([]);
  });

  it("gives each fork beat the whole label the staging spec checks", () => {
    for (const b of timeline.beats.filter((x) => x.mode === "fork")) expect(hasWholeLabel(specTexts, b.label), `beat ${b.n} label "${b.label}" is one whole text in demo.spec.ts`).toBe(true);
  });

  it("uses the fork tag the shared config holds, and the page shows that tag", async () => {
    const cfg = JSON.parse(read("config", "tutela.json"));
    expect(timeline.forkTag).toBe(cfg.fork.label);
    // The fork label line renders the tag the shared config holds.
    expect(renderToStaticMarkup(await ForkLabel())).toContain(cfg.fork.label);
    expect(specSource).toContain(timeline.forkTag);
    expect(timeline.forkBlock).toBe(cfg.fork.blockNumber);
    expect(timeline.forkBlock).toBe(drill.pinnedForkBlock);
  });

  it("says the fork tag in every fork beat and in no mainnet beat", () => {
    for (const b of timeline.beats) {
      const said = b.spoken.some((l) => l.includes(timeline.forkTag));
      expect(said, `beat ${b.n} (${b.mode})`).toBe(b.mode === "fork");
    }
  });

  it("speaks no figure from the drill: every spoken figure is shown on a staging page, so it comes from the staging run", () => {
    const spokenFromDrill = timeline.beats.flatMap((b) => b.numbers.filter((n) => n.source === "drill" && n.spoken !== false).map((n) => `beat ${b.n}: ${n.name}`));
    expect(spokenFromDrill).toEqual([]);
  });

  it("checks every drill number against docs/drill/drill.json", () => {
    const drillNums = timeline.beats.flatMap((b) => b.numbers.filter((n) => n.source === "drill"));
    expect(drillNums.length).toBeGreaterThanOrEqual(1);
    for (const n of drillNums) {
      expect(n.drill, `${n.name} names its drill path`).toBeDefined();
      expect(n.text, n.name).toBe(fromDrill(n.drill!));
    }
  });

  it("derives every spoken health factor and every USDC or NVDAc amount from a raw value, never from typed text", () => {
    const nums = timeline.beats.flatMap((b) => b.numbers.filter((n) => n.spoken !== false));
    for (const n of nums) {
      const want: FigureKind | null = /health factor/.test(n.name) ? "hf" : /in USDC/.test(n.name) ? "usdc" : /in NVDAc/.test(n.name) ? "nvdac" : null;
      if (want === null) continue;
      expect(n.figure ?? n.drill?.figure, `${n.name} is derived as ${want}`).toBe(want);
    }
  });

  it("records every run in docs/demo/runs.json with its id, the fork block and a date", () => {
    for (const [id, src] of Object.entries(recorded.sources)) {
      expect(id, "an id").toMatch(/^[a-z0-9][a-z0-9-]*$/);
      expect(src.block, `${id} names the pinned fork block`).toBe(timeline.forkBlock);
      expect(src.date, `${id} has a date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (src.kind === "run") expect(Object.keys(src.values ?? {}).length, `${id} holds its values`).toBeGreaterThan(0);
    }
    expect(recorded.sources.drill?.kind).toBe("drill");
    expect(recorded.sources.drill?.block).toBe(drill.pinnedForkBlock);
  });

  it("checks every run number against the committed run it names", () => {
    const runNums = timeline.beats.flatMap((b) => b.numbers.filter((n) => n.source === "run"));
    expect(runNums.length).toBeGreaterThanOrEqual(8);
    for (const n of runNums) {
      expect(n.drill, `${n.name} has no drill path`).toBeUndefined();
      const src = recorded.sources[runOf(n)];
      expect(src?.kind, `${n.name} names a recorded run`).toBe("run");
      expect(n.key, `${n.name} names its key in that run`).toBeTruthy();
      if (n.figure) {
        expect(src!.raw?.[n.key!], `${n.name} has a raw value in ${runOf(n)}`).toBeDefined();
        expect(n.text, `${n.name} is the page figure of ${runOf(n)}.${n.key}`).toBe(figure(n.figure, src!.raw![n.key!]!));
      } else {
        expect(n.text, `${n.name} equals ${runOf(n)}.${n.key}`).toBe(src!.values![n.key!]);
      }
    }
  });

  it("gives each beat the date of each source its numbers come from", () => {
    for (const b of timeline.beats) {
      const used = new Set(b.numbers.map((n) => (n.source === "run" ? `run:${n.run}` : "drill")));
      const named = new Set(b.recorded.map((r) => (r.source === "run" ? `run:${r.run}` : "drill")));
      expect(named, `beat ${b.n} names exactly the sources of its numbers`).toEqual(used);
      for (const r of b.recorded) {
        const src = recorded.sources[r.source === "run" ? process.env.NARRATION_RUN ?? r.run ?? "" : "drill"];
        expect(src?.kind, `beat ${b.n} ${r.source}`).toBe(r.source);
        expect(r.date, `beat ${b.n} date for ${r.source}`).toBe(src!.date);
      }
    }
  });

  it("says each spoken number in the spoken lines, and no other number", () => {
    for (const b of timeline.beats) {
      const said = b.spoken.join(" ");
      for (const n of b.numbers.filter((x) => x.spoken !== false)) expect(said, `beat ${b.n} says ${n.name}`).toContain(n.text);
      const allowed = new Set([...timeline.fixedNumbers, ...b.numbers.filter((x) => x.spoken !== false).flatMap((x) => tokens(x.text))]);
      for (const t of tokens(said)) expect(allowed.has(t), `beat ${b.n} says an unnamed number ${t}`).toBe(true);
    }
  });

  it("compares health factors only at the same fall count, and beat 4 makes that comparison", () => {
    for (const b of timeline.beats.filter((x) => x.compares)) {
      const said = b.spoken.join(" ");
      expect(b.compares!.length, `beat ${b.n} compares two or more`).toBeGreaterThanOrEqual(2);
      expect(new Set(b.compares!.map((c) => c.falls)).size, `beat ${b.n} names one fall count for every compared health factor`).toBe(1);
      for (const c of b.compares!) {
        expect(said, `beat ${b.n} says ${c.text}`).toContain(c.text);
        expect(b.numbers.some((n) => n.text === c.text), `${c.text} is a named number`).toBe(true);
      }
    }
    const beat4 = timeline.beats.find((b) => b.n === 4)!;
    expect(beat4.compares, "beat 4 compares the loan with and without the guard").toBeDefined();
    expect(beat4.spoken.join(" "), "beat 4 names the fall count").toContain("two falls");
    expect(beat4.spoken.join(" "), "beat 4 does not set the one-fall receipt value against the two-fall value").not.toContain("1.2567");
  });

  it("keeps hashes out of the spoken lines", () => {
    for (const b of timeline.beats) expect(b.spoken.join(" ")).not.toMatch(/0x[0-9a-fA-F]{8}/);
  });

  it("keeps a pending note, and no number, on the mainnet beats that wait for the mainnet protect", () => {
    for (const b of timeline.beats.filter((x) => x.mode === "mainnet")) {
      expect(b.numbers, `beat ${b.n}`).toHaveLength(0);
      expect(b.pending, `beat ${b.n}`).toBeTruthy();
    }
  });

  it("makes no promise the README risk lines rule out", () => {
    const all = timeline.beats.flatMap((b) => b.spoken).join(" ").toLowerCase();
    for (const bad of ["always", "never fail", "any crash", "guaranteed", "cannot lose", "safe from"]) expect(all, bad).not.toContain(bad);
  });

  it("holds no private path, key, RPC value or question id", () => {
    const raw = read("docs", "demo", "narration.json");
    expect(raw).not.toMatch(/\/Users\/|https?:\/\/|BASE_RPC|\bQ\d+\b|privateKey|mnemonic/i);
  });
});
