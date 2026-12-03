import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// One weekend word: "paused", never "frozen", in every string a visitor can read. Test files and e2e specs are
// excluded because they assert the old word is absent.
const roots = ["app", "lib"].map((d) => path.resolve(__dirname, "..", d));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : sourceFiles(full);
    return /\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("one weekend word", () => {
  it("finds no 'frozen' in the web sources", () => {
    const hits = roots.flatMap(sourceFiles).filter((f) => /frozen/i.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
  it("finds no 'frozen' in the glossary", () => {
    const glossary = readFileSync(path.resolve(__dirname, "..", "..", "GLOSSARY.md"), "utf8");
    expect(glossary).not.toMatch(/frozen/i);
  });
});
