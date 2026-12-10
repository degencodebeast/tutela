import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The sign-up link and its section are gone from every page, the config and the checks. The word is built from two
// parts so this file does not name it.
const word = new RegExp(["wait", "list"].join(""), "i");
const repo = path.join(import.meta.dirname, "..", "..");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === ".next" || e.name === "test-results" ? [] : files(full);
    return full === import.meta.filename ? [] : [full];
  });
}

describe("no sign-up link on the site", () => {
  const roots = ["web/app", "web/lib", "web/e2e", "config", ".claude/skills/verify"].map((r) => path.join(repo, r));
  for (const root of roots) {
    it(`${path.relative(repo, root)} has no sign-up text or file`, () => {
      const hits = files(root).filter((f) => word.test(path.basename(f)) || (/\.(ts|tsx|css|json|md|sh)$/.test(f) && word.test(readFileSync(f, "utf8"))));
      expect(hits.map((f) => path.relative(repo, f))).toEqual([]);
    });
  }
});
