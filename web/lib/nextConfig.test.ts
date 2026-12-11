import { afterEach, describe, expect, it, vi } from "vitest";

// The build's own refusal of the test wallet: next.config.ts stops a production build that asks for it.
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return (await import("../next.config")).default;
}

afterEach(() => vi.unstubAllEnvs());

describe("a build with the test wallet flag", () => {
  it("stops with the mainnet config", async () => {
    await expect(load({ TUTELA_TEST_WALLET: "1", TUTELA_CONFIG: "config/tutela.mainnet.json", VERCEL_ENV: "", VERCEL: "" })).rejects.toThrow(/test wallet/);
  });
  it("stops on any Vercel build", async () => {
    await expect(load({ TUTELA_TEST_WALLET: "1", TUTELA_CONFIG: "", VERCEL_ENV: "production", VERCEL: "" })).rejects.toThrow(/test wallet/);
    await expect(load({ TUTELA_TEST_WALLET: "1", TUTELA_CONFIG: "", VERCEL_ENV: "preview", VERCEL: "" })).rejects.toThrow(/test wallet/);
  });
  it("stops when VERCEL is set, even with no VERCEL_ENV", async () => {
    await expect(load({ TUTELA_TEST_WALLET: "1", TUTELA_CONFIG: "", VERCEL_ENV: "", VERCEL: "1" })).rejects.toThrow(/test wallet/);
  });
  it("goes on for a fork build on this computer, and writes the flag into the build", async () => {
    expect((await load({ TUTELA_TEST_WALLET: "1", TUTELA_CONFIG: "", VERCEL_ENV: "", VERCEL: "" })).env).toEqual({ TUTELA_TEST_WALLET: "1" });
  });
  it("a production build without the flag gets 0, so the page can never take the test wallets", async () => {
    expect((await load({ TUTELA_TEST_WALLET: "", TUTELA_CONFIG: "config/tutela.mainnet.json", VERCEL_ENV: "production", VERCEL: "" })).env).toEqual({ TUTELA_TEST_WALLET: "0" });
  });
});

describe("the /docs redirect", () => {
  it("is a temporary redirect (307) to the docs site, and the only one", async () => {
    const config = await load({ TUTELA_TEST_WALLET: "", TUTELA_CONFIG: "", VERCEL_ENV: "", VERCEL: "" });
    expect(await config.redirects?.()).toEqual([{ source: "/docs", destination: "https://tutela-docs.gitbook.io/tutela", permanent: false }]);
  });
});
