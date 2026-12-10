import { afterEach, describe, expect, it } from "vitest";
import forkFile from "../../config/tutela.json";
import { builderCodeSuffix } from "./builderCode";
import { CONFIGS, TEST_BUILDER_CODE, parseSharedConfig, readSharedConfig, selectConfigPath } from "./sharedConfig";

const savedConfig = process.env.TUTELA_CONFIG;

afterEach(() => {
  if (savedConfig === undefined) delete process.env.TUTELA_CONFIG;
  else process.env.TUTELA_CONFIG = savedConfig;
});

function forkWith(edit: (config: Record<string, unknown>) => void): unknown {
  const config: Record<string, unknown> = structuredClone(forkFile);
  edit(config);
  return config;
}

describe("readSharedConfig", () => {
  it("gives the page the country header that the host sets", async () => {
    const config = await readSharedConfig();
    expect(config.countryHeader).toBe("x-vercel-ip-country");
  });

  it("refuses a config without the country header", () => {
    expect(() =>
      parseSharedConfig(forkWith((c) => { delete c.countryHeader; }), "config/tutela.json"),
    ).toThrow("countryHeader");
  });

  it("refuses a fork config without a deployment, and a mode that is not fork or mainnet", () => {
    expect(() => parseSharedConfig(forkWith((c) => { delete c.deployment; }), "config/tutela.json")).toThrow("deployment");
    expect(() => parseSharedConfig(forkWith((c) => { c.mode = "staging"; }), "config/tutela.json")).toThrow("unknown mode");
  });
});

describe("the typed config map", () => {
  it("holds exactly the fork and the mainnet file, imported by the build", () => {
    expect(Object.keys(CONFIGS).sort()).toEqual(["config/tutela.json", "config/tutela.mainnet.json"]);
    expect(CONFIGS["config/tutela.json"].mode).toBe("fork");
    expect(CONFIGS["config/tutela.mainnet.json"].mode).toBe("mainnet");
  });
  it("has no address from the fork file in the mainnet entry's guard fields", () => {
    expect(JSON.stringify(CONFIGS["config/tutela.mainnet.json"])).not.toContain("deployments/fork");
  });
});

describe("the mainnet deployment", () => {
  it("names its own record, never the fork's, and the record holds the deployed guard and its block", async () => {
    const mainnet = CONFIGS["config/tutela.mainnet.json"] as Record<string, unknown>;
    expect(mainnet.deployment).toBe("config/deployments/mainnet.json");
    expect(mainnet.guardAbi).toBe("config/abi/TutelaGuard.json");
    const record = (await import("../../config/deployments/mainnet.json")).default;
    expect(record).toEqual({ contract: "TutelaGuard", deployBlock: 68584132, guard: "0x4542E059B49391e515977D17F1E1E17bEcF8E493" });
  });
  it("leaves the default config on the fork", async () => {
    expect(selectConfigPath({})).toBe("config/tutela.json");
    expect(CONFIGS["config/tutela.json"].mode).toBe("fork");
  });
  it("a mainnet config with no deployment key still reads, with no guard", () => {
    const { deployment: _d, guardAbi: _a, ...bare } = CONFIGS["config/tutela.mainnet.json"] as Record<string, unknown>;
    expect(parseSharedConfig(bare, "config/tutela.mainnet.json").guardDeployed).toBe(false);
  });
});

describe("config choice", () => {
  it("reads the fork config when TUTELA_CONFIG is unset, with a guard and the fork label", async () => {
    delete process.env.TUTELA_CONFIG;
    const config = await readSharedConfig();
    expect(config.mode).toBe("fork");
    expect(config.guardDeployed).toBe(true);
    expect(config.forkLabel).toBe("Replay on a copy of Base");
  });

  it("reads the mainnet config when TUTELA_CONFIG names it: a guard, no fork label", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.mainnet.json";
    const config = await readSharedConfig();
    expect(config.mode).toBe("mainnet");
    expect(config.guardDeployed).toBe(true);
    expect(config.forkLabel).toBe("");
    expect(config.countryHeader).toBe("x-vercel-ip-country");
  });

  it("gives the same country header in both files; the fork keeps the marked test code, mainnet the registered one", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.json";
    const fork = await readSharedConfig();
    process.env.TUTELA_CONFIG = "config/tutela.mainnet.json";
    const mainnet = await readSharedConfig();
    expect(mainnet.countryHeader).toBe(fork.countryHeader);
    expect(fork.builderCode.isTestValue).toBe(true);
    expect(mainnet.builderCode.isTestValue).toBe(false);
    expect(mainnet.builderCode.value).not.toBe(fork.builderCode.value);
  });

  it("refuses a value outside the fixed list of paths", async () => {
    for (const bad of ["config/other.json", "../etc/passwd", "/etc/passwd", "tutela.json", "config/tutela.json/../x.json"]) {
      process.env.TUTELA_CONFIG = bad;
        await expect(readSharedConfig()).rejects.toThrow(/TUTELA_CONFIG must be one of config\/tutela\.json, config\/tutela\.mainnet\.json/);
    }
  });

  it("refuses a TUTELA_CONFIG that is set but empty, with a message that says how to fix it", async () => {
    process.env.TUTELA_CONFIG = "";
    await expect(readSharedConfig()).rejects.toThrow("TUTELA_CONFIG is set but empty; unset it to use config/tutela.json");
    expect(() => selectConfigPath({ TUTELA_CONFIG: "" })).toThrow("set but empty");
  });

  it("selectConfigPath: unset and empty give the fork file", () => {
    expect(selectConfigPath({})).toBe("config/tutela.json");
    expect(selectConfigPath({ TUTELA_CONFIG: undefined })).toBe("config/tutela.json");
    expect(selectConfigPath({ TUTELA_CONFIG: "config/tutela.mainnet.json" })).toBe("config/tutela.mainnet.json");
  });
});

describe("waitlistUrl in the shared config", () => {
  it("is the Tally form link for both committed files", async () => {
    for (const file of ["config/tutela.json", "config/tutela.mainnet.json"] as const) {
      process.env.TUTELA_CONFIG = file;
      expect((await readSharedConfig()).waitlistUrl).toBe("https://tally.so/r/2jNlyb");
    }
  });

  it("carries a valid Tally link through", () => {
    const parsed = parseSharedConfig(forkWith((c) => { c.waitlistUrl = "https://tally.so/r/Qz81mN"; }), "config/tutela.json");
    expect(parsed.waitlistUrl).toBe("https://tally.so/r/Qz81mN");
  });

  it("refuses a bad link, so the start check stops the server", () => {
    expect(() => parseSharedConfig(forkWith((c) => { c.waitlistUrl = "http://tally.so/r/Qz81mN"; }), "config/tutela.json")).toThrow("waitlistUrl");
  });
});

describe("the mainnet Builder Code", () => {
  it("refuses a mainnet config that carries the marked test Builder Code", () => {
    const mainnet: Record<string, unknown> = structuredClone(CONFIGS["config/tutela.mainnet.json"]);
    mainnet.builderCode = { value: "bc_tutela_test", isTestValue: true };
    expect(() => parseSharedConfig(mainnet, "config/tutela.mainnet.json")).toThrow("test Builder Code");
  });

  it("refuses the known test Builder Code on mainnet even when it is not flagged as a test value", () => {
    const mainnet: Record<string, unknown> = structuredClone(CONFIGS["config/tutela.mainnet.json"]);
    mainnet.builderCode = { value: TEST_BUILDER_CODE, isTestValue: false };
    expect(() => parseSharedConfig(mainnet, "config/tutela.mainnet.json")).toThrow("test Builder Code");
  });

  it("the fork config carries the known test Builder Code, flagged as a test value", () => {
    expect(CONFIGS["config/tutela.json"].builderCode).toMatchObject({ value: TEST_BUILDER_CODE, isTestValue: true });
  });

  it("the page loads the registered code from the mainnet config, and its write suffix carries it", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.mainnet.json";
    const config = await readSharedConfig();
    expect(config.builderCode).toEqual({ value: "bc_kly0e8ts", isTestValue: false });
    const hex = [..."bc_kly0e8ts"].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    expect(builderCodeSuffix(config.builderCode.value)).toBe(`0x${hex}0b0080218021802180218021802180218021`);
  });
});
