import { describe, expect, it } from "vitest";
import { regionPageHtml, termsPageHtml } from "./staticPages";

function links(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1] ?? "");
}

describe("the region page", () => {
  it("gives the normal text for a closed place", () => {
    const html = regionPageHtml("closed");
    expect(html).toContain("Tutela is not available in your region");
    expect(html).not.toContain("We could not confirm your location");
  });
  it("says the location is unconfirmed, and does not say the visitor is in the US", () => {
    const html = regionPageHtml("unconfirmed");
    expect(html).toContain("We could not confirm your location");
    expect(html).not.toMatch(/United States|you are in/i);
  });
  it("says the region could not be confirmed, and does not say the visitor is in a closed place", () => {
    const html = regionPageHtml("region-unconfirmed");
    expect(html).toContain("We could not confirm your region");
    expect(html).not.toContain("We could not confirm your location");
    expect(html).not.toMatch(/United States|you are in/i);
  });
  it("has no script, no form and no outside request", () => {
    for (const html of [regionPageHtml("closed"), regionPageHtml("unconfirmed"), regionPageHtml("region-unconfirmed"), termsPageHtml()]) {
      expect(html).not.toMatch(/<script|<form|<button|<img|<link|<iframe|src=|url\(/i);
    }
  });
});

describe("the Terms page", () => {
  it("links only to the region page and Basescan", () => {
    expect(links(termsPageHtml()).sort()).toEqual(["/region", "https://basescan.org"]);
  });
  it("names OFAC-sanctioned countries and regions and keeps the draft tag", () => {
    const html = termsPageHtml();
    expect(html).toContain("OFAC-sanctioned countries and regions");
    expect(html).toContain("Draft for builder review before deploy");
  });
});
