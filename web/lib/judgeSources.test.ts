import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { deploymentName, judgeSourcesFrom, readJudgeSources, repoUrlFrom } from "./judgeSources";

const guard = "0x3333333333333333333333333333333333333333";
const tx = "0x" + "9a".repeat(32);
// The shape the demo runs file will carry for a mainnet run (fixture; the real file arrives with the demo staging ticket).
const runs = { sources: { drill: { kind: "drill" }, "mainnet-1": { kind: "run", network: "mainnet", values: { protectTx: tx } } } };

const repo = "https://github.com/degencodebeast/tutela";

describe("judge sources", () => {
  it("names the record only for a path in config/deployments", () => {
    expect(deploymentName("config/deployments/mainnet.json")).toBe("mainnet");
    expect(deploymentName("config/deployments/../../x.json")).toBeNull();
    expect(deploymentName("config/tutela.json")).toBeNull();
    expect(deploymentName(undefined)).toBeNull();
  });
  it("gives the guard from the record that the mainnet config names", () => {
    expect(judgeSourcesFrom({ mode: "mainnet", record: { guard, deployBlock: 1 }, runs: undefined })).toEqual({ guard });
  });
  it("gives no guard on mainnet without a record, and none from a bad value", () => {
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: undefined })).toEqual({});
    expect(judgeSourcesFrom({ mode: "mainnet", record: { guard: 5 }, runs: undefined })).toEqual({});
  });
  it("never links a fork guard to Basescan", () => {
    expect(judgeSourcesFrom({ mode: "fork", record: { guard, deployBlock: 1 }, runs: undefined })).toEqual({});
  });
  it("takes the receipt from a mainnet run, and none from fork runs", () => {
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs })).toEqual({ protectTx: tx });
    const forkOnly = { sources: { a: { kind: "run", network: "fork", values: { protectTx: tx } } } };
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: forkOnly })).toEqual({});
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: "junk" })).toEqual({});
  });
  it("skips a mainnet run with a malformed hash and takes the next valid one", () => {
    const mixed = { sources: { bad: { network: "mainnet", values: { protectTx: "0x12" } }, good: { network: "mainnet", values: { protectTx: tx } } } };
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: mixed })).toEqual({ protectTx: tx });
  });
  it("hides every mainnet link from the shipped fork config", async () => {
    expect(await readJudgeSources({})).toEqual({ repoUrl: repo });
  });
  it("gives the deployed guard, and no receipt yet, from the shipped mainnet config", async () => {
    expect(await readJudgeSources({ TUTELA_CONFIG: "config/tutela.mainnet.json" })).toEqual({ guard: "0x4542E059B49391e515977D17F1E1E17bEcF8E493", repoUrl: repo });
  });
});

describe("repository address", () => {
  it("is absent when the judge data has no repoUrl, and when the value is not an https address", () => {
    expect(repoUrlFrom({})).toBeUndefined();
    expect(repoUrlFrom({ repoUrl: "" })).toBeUndefined();
    expect(repoUrlFrom({ repoUrl: "javascript:alert(1)" })).toBeUndefined();
    expect(repoUrlFrom({ repoUrl: "http://example.test/a/b" })).toBeUndefined();
    expect(repoUrlFrom(5)).toBeUndefined();
  });
  it("is the https address without a trailing slash when set", () => {
    expect(repoUrlFrom({ repoUrl: "https://example.test/owner/repo/" })).toBe("https://example.test/owner/repo");
  });
  it("is the public repository in the shipped judge data", async () => {
    expect((await readJudgeSources({})).repoUrl).toBe(repo);
  });
});

// A copy of the shape of the demo runs file on the staging branch today: sources with kind, command, block, date and values, and no network key.
const stagingRuns = {
  note: "Where each number comes from.",
  sources: {
    drill: { kind: "drill", file: "docs/drill/drill.json", block: 62300000, date: "2026-12-07" },
    "stage-2026-12-09-b": {
      kind: "run",
      command: "scripts/demo-stage.sh",
      block: 62300000,
      date: "2026-12-09",
      values: { liquidationTx: "0x" + "42".repeat(32), strangerProtectTx: "0x" + "d6".repeat(32), frozenTx: "0x" + "c8".repeat(32) },
    },
  },
};

describe("the demo runs file as it is today", () => {
  it("gives no mainnet receipt, because no run names the network mainnet", () => {
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: stagingRuns })).toEqual({});
  });
  it("gives the receipt once a run adds network mainnet and protectTx beside the fork runs", () => {
    const withMainnet = {
      ...stagingRuns,
      sources: { ...stagingRuns.sources, "mainnet-1": { kind: "run", command: "builder test", block: 1, date: "2026-12-12", network: "mainnet", values: { protectTx: tx } } },
    };
    expect(judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: withMainnet })).toEqual({ protectTx: tx });
  });
});

describe("the real demo runs file in this repository", () => {
  // The rule, not today's content: a receipt link exists if and only if the file holds a run on mainnet with a well-formed protect hash.
  it("gives a receipt link if and only if it holds a valid mainnet source", () => {
    const real = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "..", "docs", "demo", "runs.json"), "utf8"));
    const sources = Object.values(real.sources) as { network?: string; values?: { protectTx?: string } }[];
    expect(sources.length).toBeGreaterThan(0);
    const valid = sources.find((s) => s.network === "mainnet" && /^0x[0-9a-fA-F]{64}$/.test(s.values?.protectTx ?? ""));
    const got = judgeSourcesFrom({ mode: "mainnet", record: undefined, runs: real });
    expect(got.protectTx).toBe(valid?.values?.protectTx);
    expect("protectTx" in got).toBe(valid !== undefined);
  });
});
