import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// TUTELA_CONFIG picks the config at run time. A route that reads the config and is prerendered keeps the build's choice.
function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return routeFiles(full);
    return /^(page|layout|route)\.tsx?$/.test(e.name) ? [full] : [];
  });
}

describe("every route that reads the config is rendered per request", () => {
  const reads = routeFiles(import.meta.dirname).filter((f) => /readSharedConfig|readTermsInput|ForkLabel/.test(readFileSync(f, "utf8")));
  it("finds the routes that read the config", () => {
    expect(reads.length).toBeGreaterThanOrEqual(5);
  });
  for (const file of reads) {
    it(`${path.relative(import.meta.dirname, file)} exports dynamic = "force-dynamic"`, () => {
      expect(readFileSync(file, "utf8")).toMatch(/export const dynamic = "force-dynamic"/);
    });
  }
});
