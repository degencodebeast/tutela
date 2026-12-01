import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSharedConfig } from "./sharedConfig";

const repoRoot = path.join(import.meta.dirname, "..", "..");
const savedRoot = process.env.TUTELA_ROOT;

afterEach(() => {
  if (savedRoot === undefined) delete process.env.TUTELA_ROOT;
  else process.env.TUTELA_ROOT = savedRoot;
});

async function rootWithConfig(edit: (config: Record<string, unknown>) => void): Promise<string> {
  const config: Record<string, unknown> = JSON.parse(await readFile(path.join(repoRoot, "config", "tutela.json"), "utf8"));
  edit(config);
  const root = await mkdtemp(path.join(tmpdir(), "tutela-config-"));
  await mkdir(path.join(root, "config"));
  await writeFile(path.join(root, "config", "tutela.json"), JSON.stringify(config));
  return root;
}

describe("readSharedConfig", () => {
  it("gives the page the country header that the host sets", async () => {
    process.env.TUTELA_ROOT = repoRoot;
    const config = await readSharedConfig();
    expect(config.countryHeader).toBe("x-vercel-ip-country");
  });

  it("refuses a config without the country header", async () => {
    process.env.TUTELA_ROOT = await rootWithConfig((c) => {
      delete c.countryHeader;
    });
    await expect(readSharedConfig()).rejects.toThrow("countryHeader");
  });
});
