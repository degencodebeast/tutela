import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readTermsInput } from "./termsConfig";

const realRoot = path.join(import.meta.dirname, "..", "..");
const GUARD = "0x2222222222222222222222222222222222222222";

async function fixture(input: {
  mode: string;
  guard?: string;
  limits?: unknown;
  deploymentPath?: string;
}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "terms-"));
  await mkdir(path.join(root, "config", "deployments"), { recursive: true });
  await mkdir(path.join(root, "docs"), { recursive: true });
  const deployment = input.deploymentPath ?? "config/deployments/mainnet.json";
  await writeFile(path.join(root, "config", "tutela.json"), JSON.stringify({ mode: input.mode, deployment }));
  if (input.guard !== undefined) {
    await writeFile(path.join(root, deployment), JSON.stringify({ guard: input.guard }));
  }
  await writeFile(
    path.join(root, "docs", "guard-limits.json"),
    JSON.stringify(input.limits ?? { bandCeilingBps: 111, feeBps: 22, tipMaxBps: 333 }),
  );
  return root;
}

describe("readTermsInput", () => {
  it("reads the three numbers from the shared limits file", async () => {
    const input = await readTermsInput(await fixture({ mode: "mainnet" }));
    expect(input.limits).toEqual({ bandCeilingBps: 111, feeBps: 22, tipMaxBps: 333 });
  });
  it("reads the real limits file", async () => {
    const input = await readTermsInput(realRoot);
    expect(input.limits).toEqual({ bandCeilingBps: 250, feeBps: 10, tipMaxBps: 200 });
  });
  it("links basescan.org while no mainnet guard address is in the config", async () => {
    expect((await readTermsInput(await fixture({ mode: "mainnet" }))).basescanUrl).toBe("https://basescan.org");
    expect((await readTermsInput(realRoot)).basescanUrl).toBe("https://basescan.org");
  });
  it("links the address page when mode is mainnet and the deployment has a guard address", async () => {
    const input = await readTermsInput(await fixture({ mode: "mainnet", guard: GUARD }));
    expect(input.basescanUrl).toBe(`https://basescan.org/address/${GUARD}`);
  });
  it("does not link a fork address", async () => {
    const input = await readTermsInput(await fixture({ mode: "fork", guard: GUARD }));
    expect(input.basescanUrl).toBe("https://basescan.org");
  });
  it("does not put a malformed guard value in the link", async () => {
    for (const guard of ['0x"><script>', "0x1234", GUARD + "0"]) {
      const input = await readTermsInput(await fixture({ mode: "mainnet", guard }));
      expect(input.basescanUrl).toBe("https://basescan.org");
    }
  });
  it("refuses a limits file that is not three whole numbers", async () => {
    for (const limits of [{ bandCeilingBps: 250, feeBps: 10 }, { bandCeilingBps: "250", feeBps: 10, tipMaxBps: 200 }, { bandCeilingBps: 2.5, feeBps: 10, tipMaxBps: 200 }]) {
      await expect(readTermsInput(await fixture({ mode: "mainnet", limits }))).rejects.toThrow();
    }
  });
});
