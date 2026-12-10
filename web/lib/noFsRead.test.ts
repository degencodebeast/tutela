import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const webDir = path.join(import.meta.dirname, "..");

const isSource = (name: string): boolean => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(name) && !/\.test\./.test(name);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return isSource(entry.name) ? [full] : [];
  });
}

// A Vercel build traces only what the code imports. A file read by path at run time is not in the trace, so it fails
// there with ENOENT. Page and server code therefore reads shared files with `import`, never from disk.
// Any string literal naming the module counts, whatever comes before it (import, require, getBuiltinModule, a variable).
const FS_MODULE = /["'`](?:node:)?fs(?:\/promises)?["'`]|\bgetBuiltinModule\b/;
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
      'const { readFile: r } = process.getBuiltinModule("fs/promises"); r("a")',
      'const m = "node:fs"; import(m).then(({ readFileSync: r }) => r("a"))',
      'const fs = require("node:fs").readFileSync("a");',
    ]) {
      expect(FS_MODULE.test(bad) || FS_CALL.test(bad), bad).toBe(true);
    }
  });
  it("scans every script extension, tests excluded", () => {
    for (const name of ["a.ts", "a.tsx", "a.mts", "a.cts", "a.js", "a.jsx", "a.mjs", "a.cjs"]) expect(isSource(name), name).toBe(true);
    for (const name of ["a.test.ts", "a.json", "a.css"]) expect(isSource(name), name).toBe(false);
  });
  it("uses no NEXT_PUBLIC value, so no address reaches the browser through the environment; the one exception is Privy's public app id, read in one file", () => {
    const users: string[] = [];
    for (const file of guarded()) {
      const src = readFileSync(file, "utf8");
      if (src.includes("NEXT_PUBLIC_PRIVY_APP_ID")) users.push(path.relative(webDir, file));
      expect(src.replaceAll("NEXT_PUBLIC_PRIVY_APP_ID", ""), path.relative(webDir, file)).not.toContain("NEXT_PUBLIC_");
    }
    expect(users).toEqual([path.join("lib", "siteWallet.ts")]);
  });
  it("has no repoRoot or TUTELA_ROOT left", () => {
    for (const file of guarded()) {
      const src = readFileSync(file, "utf8");
      expect(src, path.relative(webDir, file)).not.toMatch(/repoRoot|TUTELA_ROOT/);
    }
  });
});
