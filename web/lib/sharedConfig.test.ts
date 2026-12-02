import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSharedConfig, selectConfigPath } from "./sharedConfig";

const repoRoot = path.join(import.meta.dirname, "..", "..");
const savedRoot = process.env.TUTELA_ROOT;
const savedConfig = process.env.TUTELA_CONFIG;

afterEach(() => {
  if (savedConfig === undefined) delete process.env.TUTELA_CONFIG;
  else process.env.TUTELA_CONFIG = savedConfig;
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

describe("config choice", () => {
  it("reads the fork config when TUTELA_CONFIG is unset, with a guard and the fork label", async () => {
    delete process.env.TUTELA_CONFIG;
    process.env.TUTELA_ROOT = repoRoot;
    const config = await readSharedConfig();
    expect(config.mode).toBe("fork");
    expect(config.guardDeployed).toBe(true);
    expect(config.forkLabel).toBe("Replay on a copy of Base");
  });

  it("reads the mainnet config when TUTELA_CONFIG names it: no guard, no fork label", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.mainnet.json";
    process.env.TUTELA_ROOT = repoRoot;
    const config = await readSharedConfig();
    expect(config.mode).toBe("mainnet");
    expect(config.guardDeployed).toBe(false);
    expect(config.forkLabel).toBe("");
    expect(config.countryHeader).toBe("x-vercel-ip-country");
  });

  it("gives the same country header and builder code in both files", async () => {
    process.env.TUTELA_ROOT = repoRoot;
    process.env.TUTELA_CONFIG = "config/tutela.json";
    const fork = await readSharedConfig();
    process.env.TUTELA_CONFIG = "config/tutela.mainnet.json";
    const mainnet = await readSharedConfig();
    expect(mainnet.countryHeader).toBe(fork.countryHeader);
    expect(mainnet.builderCode).toEqual(fork.builderCode);
  });

  it("refuses a value outside the fixed list of paths", async () => {
    for (const bad of ["config/other.json", "../etc/passwd", "/etc/passwd", "tutela.json", "config/tutela.json/../x.json"]) {
      process.env.TUTELA_CONFIG = bad;
      process.env.TUTELA_ROOT = repoRoot;
      await expect(readSharedConfig()).rejects.toThrow(/TUTELA_CONFIG must be one of config\/tutela\.json, config\/tutela\.mainnet\.json/);
    }
  });

  it("refuses a TUTELA_CONFIG that is set but empty, with a message that says how to fix it", async () => {
    process.env.TUTELA_CONFIG = "";
    process.env.TUTELA_ROOT = repoRoot;
    await expect(readSharedConfig()).rejects.toThrow("TUTELA_CONFIG is set but empty; unset it to use config/tutela.json");
    expect(() => selectConfigPath({ TUTELA_CONFIG: "" })).toThrow("set but empty");
  });

  it("selectConfigPath: unset and empty give the fork file", () => {
    expect(selectConfigPath({})).toBe("config/tutela.json");
    expect(selectConfigPath({ TUTELA_CONFIG: undefined })).toBe("config/tutela.json");
    expect(selectConfigPath({ TUTELA_CONFIG: "config/tutela.mainnet.json" })).toBe("config/tutela.mainnet.json");
  });
});
