import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const { default: HealthStart, metadata } = await import("./page");
const { metadata: addressMetadata } = await import("./[address]/page");

describe("/health", () => {
  it("is called Check a loan: tab title, heading and button", async () => {
    expect(metadata).toEqual({ title: "Check a loan" });
    expect(addressMetadata).toEqual({ title: "Check a loan" });
    const html = renderToStaticMarkup(await HealthStart({ searchParams: Promise.resolve({}) }));
    expect(html).toMatch(/<h1[^>]*>Check a loan<\/h1>/);
    expect(html).toMatch(/<button[^>]*>Check a loan<\/button>/);
    expect(html).not.toMatch(/Loan health|Check loan\b/);
  });
});
