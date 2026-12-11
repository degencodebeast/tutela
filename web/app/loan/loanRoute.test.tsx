import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() => vi.fn((to: string) => {
  throw new Error(`REDIRECT ${to}`);
}));
vi.mock("next/navigation", () => ({ redirect, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
const deployed = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/sharedConfig", () => ({ readSharedConfig: async () => ({ guardDeployed: deployed.value }) }));

const { default: LoanPage } = await import("./page");
const ADDRESS = "0x0000000000000000000000000000000000000094";

describe("/loan", () => {
  it("shows the wallet prompt and never redirects to the start page when no address is given", async () => {
    const html = renderToStaticMarkup(await LoanPage({ searchParams: Promise.resolve({}) }));
    expect(redirect).not.toHaveBeenCalled();
    // Before the wallet is known (the server's render) the page shows the neutral checking state, never the connect step.
    expect(html).toContain("Checking your wallet");
    expect(html).not.toContain("Connect wallet");
    expect(html).toMatch(/aria-current="page"[^>]*>Your loan/);
  });
  it("still sends an old link, /loan?address=, to that loan", async () => {
    await expect(LoanPage({ searchParams: Promise.resolve({ address: ` ${ADDRESS} ` }) })).rejects.toThrow(`REDIRECT /loan/${ADDRESS}`);
  });
  it("says not deployed when no guard is deployed", async () => {
    deployed.value = false;
    const html = renderToStaticMarkup(await LoanPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Tutela isn&#x27;t live yet");
    expect(html).toContain("You can still check any loan.");
  });
});
