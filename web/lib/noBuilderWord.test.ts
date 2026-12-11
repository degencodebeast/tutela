import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The site speaks as "we" and "our", never as "the builder". Code comments and test names do not count; Base's product name "Builder Code"
// is a name, like "Built on Base". Checked: every app and lib source with its comments taken out, and the data files the pages show.
const web = path.join(import.meta.dirname, "..");
const repo = path.join(web, "..");
const SHOWN_DATA = ["docs/loan-test-proof.json", "docs/drill/drill.json", "docs/guard-limits.json"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && e.name !== "hookHarness.ts" ? [p] : [];
  });
}

function withoutComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|[^:"'`\\])\/\/.*$/, "$1"))
    .join("\n");
}

export function builderWords(text: string): string[] {
  return [...text.matchAll(/\bbuilders?\b(?! Code)/gi)].map((m) => text.slice(Math.max(0, m.index - 30), m.index + 30));
}

describe("no visible builder word", () => {
  it("finds the word in a string, but not in a comment or in Builder Code", () => {
    expect(builderWords(withoutComments('// the builder\nconst a = "The builder buys a stock token.";\nconst b = "Builder Code";'))).toHaveLength(1);
    expect(builderWords(withoutComments("const url = \"https://example.com\"; /* the builder */ const c = 1;"))).toEqual([]);
  });
  it("is in no app or lib source string", () => {
    const hits = [...sources(path.join(web, "app")), ...sources(path.join(web, "lib")), path.join(web, "proxy.ts")].flatMap((f) =>
      builderWords(withoutComments(readFileSync(f, "utf8"))).map((h) => `${path.relative(web, f)}: ${h}`),
    );
    expect(hits).toEqual([]);
  });
  it("is in no data file a page shows", () => {
    for (const f of SHOWN_DATA) expect(builderWords(readFileSync(path.join(repo, f), "utf8")), f).toEqual([]);
  });
});
