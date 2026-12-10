import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CONFIGS } from "./sharedConfig";
import { DEPLOYMENT_FILES, guardNoteFrom, missingDeploymentFiles, readGuardNote } from "./guardNote";
import { proxy } from "../proxy";
import { GET as regionGet } from "../app/region/route";
import { basescanUrlFor, readTermsInput } from "./termsConfig";

const MAINNET_GUARD = "0x4542E059B49391e515977D17F1E1E17bEcF8E493";
const MAINNET_FILE = "config/deployments/mainnet.json";

afterEach(() => vi.unstubAllEnvs());

describe("guardNoteFrom", () => {
  const mainnet = { mode: "mainnet", deployment: MAINNET_FILE };
  it("gives the mainnet guard when the mainnet config names a deployment file that holds an address", () => {
    expect(guardNoteFrom(mainnet, { [MAINNET_FILE]: { guard: MAINNET_GUARD } })).toEqual({ kind: "mainnet", guard: MAINNET_GUARD });
  });
  it("says none only when the mainnet config names no deployment", () => {
    expect(guardNoteFrom({ mode: "mainnet" }, {})).toEqual({ kind: "none" });
  });
  it("says unreadable when the config names a file that is not imported or holds a bad address", () => {
    expect(guardNoteFrom(mainnet, {})).toEqual({ kind: "unreadable" });
    expect(guardNoteFrom(mainnet, { [MAINNET_FILE]: { guard: "0x1234" } })).toEqual({ kind: "unreadable" });
    expect(guardNoteFrom(mainnet, { [MAINNET_FILE]: null })).toEqual({ kind: "unreadable" });
    expect(guardNoteFrom("nonsense", {})).toEqual({ kind: "unreadable" });
  });
  it("never carries a fork address", () => {
    const note = guardNoteFrom({ mode: "fork", deployment: "config/deployments/fork.json" }, { "config/deployments/fork.json": { guard: MAINNET_GUARD } });
    expect(note).toEqual({ kind: "fork" });
  });
});

describe("the build imports every deployment file a config names", () => {
  it("has no missing file in the real configs", () => {
    expect(missingDeploymentFiles(Object.values(CONFIGS), DEPLOYMENT_FILES)).toEqual([]);
  });
  it("reports a mainnet config that names a deployment with no imported file", () => {
    expect(missingDeploymentFiles([{ mode: "mainnet", deployment: "config/deployments/other.json" }], DEPLOYMENT_FILES)).toEqual([
      "config/deployments/other.json",
    ]);
  });
});

describe("readGuardNote", () => {
  it("reads the mainnet guard from the imported mainnet deployment", () => {
    expect(readGuardNote({ TUTELA_CONFIG: "config/tutela.mainnet.json" })).toEqual({ kind: "mainnet", guard: MAINNET_GUARD });
  });
  it("says fork for the default config", () => {
    expect(readGuardNote({})).toEqual({ kind: "fork" });
  });
  it("says unreadable, and does not throw, for a bad TUTELA_CONFIG", () => {
    expect(readGuardNote({ TUTELA_CONFIG: "../elsewhere.json" })).toEqual({ kind: "unreadable" });
  });
});

describe("the blocked-page handlers", () => {
  const blocked = () => new NextRequest("http://localhost/health", { headers: {} });

  async function proxyBody(): Promise<{ status: number; html: string }> {
    vi.stubEnv("TUTELA_DEV_COUNTRY", "US");
    const res = await proxy(blocked());
    return { status: res.status, html: await res.text() };
  }

  it("proxy, mainnet config: names the mainnet guard and does not say not deployed", async () => {
    vi.stubEnv("TUTELA_CONFIG", "config/tutela.mainnet.json");
    const { status, html } = await proxyBody();
    expect(status).toBe(451);
    expect(html).toContain(`<code>spender</code> (the guard): <code>${MAINNET_GUARD}</code>`);
    expect(html).not.toContain("Not live on Base yet");
  });
  it("GET /region, mainnet config: names the mainnet guard and does not say not deployed", async () => {
    vi.stubEnv("TUTELA_CONFIG", "config/tutela.mainnet.json");
    const html = await regionGet().text();
    expect(html).toContain(`<code>spender</code> (the guard): <code>${MAINNET_GUARD}</code>`);
    expect(html).not.toContain("Not live on Base yet");
  });
  it("proxy and /region, fork config: show a test-run text and no fork guard as a spender", async () => {
    vi.stubEnv("TUTELA_CONFIG", undefined);
    const forkGuard = (DEPLOYMENT_FILES["config/deployments/fork.json"] as { guard: string }).guard;
    for (const html of [(await proxyBody()).html, await regionGet().text()]) {
      expect(html).toContain("This is a test run on a copy of Base, not real money");
      expect(html).not.toContain(forkGuard);
      expect(html).not.toContain("Not live on Base yet");
    }
  });
  it("proxy still fails closed when the config cannot be read", async () => {
    vi.stubEnv("TUTELA_CONFIG", "../elsewhere.json");
    vi.stubEnv("TUTELA_DEV_COUNTRY", "US");
    const res = await proxy(blocked());
    expect(res.status).toBe(403);
  });
});

describe("the Terms link", () => {
  it("goes to the mainnet guard address page from the shared deployment file", async () => {
    expect((await readTermsInput({ TUTELA_CONFIG: "config/tutela.mainnet.json" })).basescanUrl).toBe(`https://basescan.org/address/${MAINNET_GUARD}`);
  });
  it("stays the Basescan home page for the fork config", async () => {
    expect((await readTermsInput({})).basescanUrl).toBe("https://basescan.org");
    expect(basescanUrlFor({ mode: "fork" }, { guard: MAINNET_GUARD })).toBe("https://basescan.org");
  });
});
