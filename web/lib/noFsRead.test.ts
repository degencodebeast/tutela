import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const webDir = path.join(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

// A Vercel build traces only what the code imports. A file read by path at run time is not in the trace, so it fails
// there with ENOENT. Page and server code therefore reads shared files with `import`, never from disk.
const FS_MODULE = /(?:from|import|require)\s*\(?\s*["'](?:node:)?fs(?:\/promises)?["']/;
const FS_CALL = /\b(?:readFile|readFileSync|createReadStream|readdir|readdirSync)\s*\(/;

const guarded = (): string[] => [
  ...sourceFiles(path.join(webDir, "app")),
  ...sourceFiles(path.join(webDir, "lib")),
  path.join(webDir, "proxy.ts"),
];

describe("no file read by path under web/app, web/lib and web/proxy.ts", () => {
  it("scans real files", () => {
    expect(guarded().length).toBeGreaterThan(10);
  });
  it("finds no fs import or read call", () => {
    for (const file of guarded()) {
      const src = readFileSync(file, "utf8");
      expect(FS_MODULE.test(src), `${path.relative(webDir, file)} imports fs`).toBe(false);
      expect(FS_CALL.test(src), `${path.relative(webDir, file)} reads a file`).toBe(false);
    }
  });
  it("catches each form of a read", () => {
    for (const bad of [
      'import { readFile } from "node:fs/promises";',
      "import fs from 'fs';",
      'const fs = require("node:fs");',
      'const m = await import("fs/promises");',
      "const t = readFileSync(p, 'utf8');",
      "await readFile(p);",
    ]) {
      expect(FS_MODULE.test(bad) || FS_CALL.test(bad), bad).toBe(true);
    }
  });
  it("uses no NEXT_PUBLIC value, so no address reaches the browser through the environment", () => {
    for (const file of guarded()) {
      expect(readFileSync(file, "utf8"), path.relative(webDir, file)).not.toContain("NEXT_PUBLIC_");
    }
  });
  it("has no repoRoot or TUTELA_ROOT left", () => {
    for (const file of guarded()) {
      const src = readFileSync(file, "utf8");
      expect(src, path.relative(webDir, file)).not.toMatch(/repoRoot|TUTELA_ROOT/);
    }
  });
});
