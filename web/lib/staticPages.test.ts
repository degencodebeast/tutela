import { describe, expect, it } from "vitest";
import { regionPageHtml, termsPageHtml, type TermsInput } from "./staticPages";

// Distinct values, so a swap between any two numbers fails: 1.11%, 0.22%, 3.33%.
const terms: TermsInput = {
  basescanUrl: "https://basescan.org",
  limits: { bandCeilingBps: 111, feeBps: 22, tipMaxBps: 333 },
};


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
    for (const html of [regionPageHtml("closed"), regionPageHtml("unconfirmed"), regionPageHtml("region-unconfirmed"), termsPageHtml(terms)]) {
      expect(html).not.toMatch(/<script|<form|<button|<img|<link|<iframe|src=|url\(/i);
    }
  });
});

function items(html: string): string[] {
  return [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1] ?? "");
}

describe("the Terms page", () => {
  it("holds the ten lines exactly and in order", () => {
    expect(items(termsPageHtml(terms))).toEqual([
      "People in the United States, and in OFAC-sanctioned countries and regions, may not use this site.",
      "Tutela is not insurance.",
      "Tutela gives no guarantee.",
      "The contracts are unaudited.",
      "The guard can sell part of your stock to repay your loan, only within the rule you set. Each protect may sell at up to 1.11% below the market price, charges a fee of at most 0.22% of the repay, and pays the keeper a tip of at most 3.33% of the repay. The setup screen shows your exact numbers before you sign.",
      "The guard can fail to act, for example if Aave pauses a market or a price feed is stale. Your loan can still be liquidated.",
      "You can turn the guard off at any time.",
      "Nothing on this site is financial advice. You use it at your own risk.",
      "You keep your own assets. Tutela never holds your keys.",
      "The block covers this site, not the chain.",
    ]);
  });
  it("has no draft tag", () => {
    expect(termsPageHtml(terms)).not.toMatch(/draft|builder review/i);
  });
  it("shows the numbers of the limits it is given", () => {
    const html = termsPageHtml({ ...terms, limits: { bandCeilingBps: 250, feeBps: 10, tipMaxBps: 200 } });
    expect(html).toContain("up to 2.5% below");
    expect(html).toContain("at most 0.1% of the repay");
    expect(html).toContain("at most 2% of the repay");
  });
  it("links only to the region page and the Basescan address it is given", () => {
    expect(links(termsPageHtml(terms)).sort()).toEqual(["/region", "https://basescan.org"]);
    const url = "https://basescan.org/address/0x1111111111111111111111111111111111111111";
    expect(links(termsPageHtml({ ...terms, basescanUrl: url })).sort()).toEqual(["/region", url]);
  });
});
