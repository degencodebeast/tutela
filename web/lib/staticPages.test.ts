import { describe, expect, it } from "vitest";
import type { GuardNote } from "./guardNote";
import { GITHUB_URL, US_LINE, X_URL } from "./footerData";
import { regionPageHtml, staticFooterHtml, termsPageHtml, type TermsInput } from "./staticPages";

// Distinct values, so a swap between any two numbers fails: 1.11%, 0.22%, 3.33%.
const terms: TermsInput = {
  basescanUrl: "https://basescan.org",
  limits: { bandCeilingBps: 111, feeBps: 22, tipMaxBps: 333 },
};


function links(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1] ?? "");
}

const NONE: GuardNote = { kind: "none" };

describe("the footer of the region and Terms pages", () => {
  it("carries the landing footer links and notice as plain text, with no script", () => {
    expect(GITHUB_URL).toBe("");
    for (const html of [regionPageHtml("closed", NONE), termsPageHtml(terms)]) {
      const footer = html.slice(html.indexOf("<footer"), html.indexOf("</footer>"));
      expect(footer).toContain("Built on Base");
      expect(footer).toMatch(/<a href="\/terms">Terms<\/a>/);
      expect(footer).toContain(`<a href="${X_URL}">X</a>`);
      expect(footer).toContain(US_LINE);
      expect(footer).not.toContain("GitHub");
      expect(html.indexOf("</main>")).toBeLessThan(html.indexOf("<footer"));
      expect(html).not.toMatch(/<script|<img/i);
    }
  });
  it("adds GitHub only for an https address", () => {
    expect(staticFooterHtml("https://github.com/example/repo")).toContain('<a href="https://github.com/example/repo">GitHub</a>');
    expect(staticFooterHtml("http://github.com/x")).not.toContain("GitHub");
  });
});

describe("the region page", () => {
  it("gives the normal text for a closed place", () => {
    const html = regionPageHtml("closed", NONE);
    expect(html).toContain("Tutela is not available in your region");
    expect(html).not.toContain("We could not confirm your location");
  });
  it("says the location is unconfirmed, and does not say the visitor is in the US", () => {
    const html = regionPageHtml("unconfirmed", NONE);
    expect(html).toContain("We could not confirm your location");
    expect(html.slice(0, html.indexOf("<footer"))).not.toMatch(/United States|you are in/i);
  });
  it("says the region could not be confirmed, and does not say the visitor is in a closed place", () => {
    const html = regionPageHtml("region-unconfirmed", NONE);
    expect(html).toContain("We could not confirm your region");
    expect(html).not.toContain("We could not confirm your location");
    expect(html.slice(0, html.indexOf("<footer"))).not.toMatch(/United States|you are in/i);
  });
  it("links the name to the start page with a plain anchor", () => {
    for (const html of [regionPageHtml("closed", NONE), termsPageHtml(terms)]) {
      expect(html).toMatch(/<a [^>]*href="\/"[^>]*>Tutela<\/a>/);
    }
  });
  it("has no script, no form and no outside request", () => {
    for (const html of [regionPageHtml("closed", NONE), regionPageHtml("unconfirmed", NONE), regionPageHtml("region-unconfirmed", NONE), termsPageHtml(terms)]) {
      expect(html).not.toMatch(/<script|<form|<button|<img|<link|<iframe|src=|url\(/i);
    }
  });
});

describe("the region page: turn the guard off without this site", () => {
  const TAKER = "0x8481204E528735aF2F3391AD98f36E757A56D695";
  const SPOKE = "0x17905Db0e4A3514467539956c084180616AE7B8D";
  const GUARD = "0x00000000000000000000000000000000000000Ab";

  function cells(html: string): string[][] {
    return [...html.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) => [m[1] ?? "", m[2] ?? ""]);
  }

  it("gives the one wallet call: approveWithdraw on the Taker, the spoke, the stock's reserve id, the guard, amount 0", () => {
    const html = regionPageHtml("closed", NONE);
    expect(html).toContain("Turn the guard off without this site");
    expect(html).toContain(TAKER);
    expect(html).toContain("approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount)");
    expect(html).toContain(SPOKE);
    expect(html).toMatch(/<code>amount<\/code>: <code>0<\/code>/);
  });
  it("lists the reserve id of each stock exactly", () => {
    expect(cells(regionPageHtml("closed", NONE))).toEqual([
      ["AAPLc", "0"], ["AMZNc", "1"], ["GOOGLc", "2"], ["METAc", "3"],
      ["MSFTc", "4"], ["NVDAc", "5"], ["TSLAc", "6"], ["SPCXc", "8"],
    ]);
  });
  it("says not to remove the Taker as position manager, which breaks other apps", () => {
    const html = regionPageHtml("closed", NONE);
    expect(html).toContain("Do not use <code>setUserPositionManager</code> to remove the TakerPositionManager for this: other apps that use it for your loan stop working too.");
    expect(html).toContain("with a guard limit of 0 it cannot act");
    expect(html).toContain("Values to enter:");
    expect(html).toContain("<code>spoke</code> (Aave's stock market): ");
    expect(html).toContain("<code>reserveId</code>: the number of your guarded stock, from the table below");
    expect(html).toContain("<th>Stock number (reserveId)</th>");
    expect(html).toContain("Once off, the guard cannot touch your stock, and every protect is refused.");
    expect(html).not.toMatch(/\b(allowance|Arguments|reserve id|mainnet|fork)\b/);
  });
  it("marks the spender as not deployed yet while there is no mainnet guard, with no address", () => {
    const html = regionPageHtml("closed", NONE);
    expect(html).toContain("Not live on Base yet");
    expect(html).not.toContain("The exact steps are not written yet");
    const addresses = html.match(/0x[0-9a-fA-F]{40}/g) ?? [];
    expect(new Set(addresses)).toEqual(new Set([TAKER, SPOKE]));
  });
  it("shows the mainnet guard as the spender once there is one, with no placeholder", () => {
    const html = regionPageHtml("closed", { kind: "mainnet", guard: GUARD });
    expect(html).toContain(`<code>spender</code> (the guard): <code>${GUARD}</code>`);
    expect(html).not.toContain("Not live on Base yet");
  });
  it("says the address could not be read, never not deployed, when the record is unreadable", () => {
    const html = regionPageHtml("closed", { kind: "unreadable" });
    expect(html).toContain("The address could not be read.");
    expect(html).not.toContain("Not live on Base yet");
  });
  it("says test run for a fork config, with no guard address", () => {
    const html = regionPageHtml("closed", { kind: "fork" });
    expect(html).toContain("This is a test run on a copy of Base, not real money");
    expect(new Set(html.match(/0x[0-9a-fA-F]{40}/g) ?? [])).toEqual(new Set([TAKER, SPOKE]));
  });
  it("refuses a guard value that is not an address", () => {
    expect(() => regionPageHtml("closed", { kind: "mainnet", guard: "0x1234" })).toThrow();
    expect(() => regionPageHtml("closed", { kind: "mainnet", guard: "<b>0x00000000000000000000000000000000000000Ab</b>" })).toThrow();
  });
  it("gives the same steps for every block reason", () => {
    const section = (html: string) => html.slice(html.indexOf("<h2>Turn the guard off"));
    expect(section(regionPageHtml("unconfirmed", NONE))).toEqual(section(regionPageHtml("closed", NONE)));
    expect(section(regionPageHtml("region-unconfirmed", NONE))).toEqual(section(regionPageHtml("closed", NONE)));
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
      "The guard can sell part of your stock to repay your loan, only within the rule you set. Each protect may sell up to 1.11% below the market price, charges a fee of at most 0.22% of the amount repaid, and pays a tip of at most 3.33% of the amount repaid to whoever runs protect. The setup screen shows your exact numbers before you sign.",
      "The guard can fail to act, for example if Aave pauses a stock or a price is too old. Your loan can still be liquidated.",
      "You can turn the guard off at any time.",
      "Nothing on this site is financial advice. You use it at your own risk.",
      "You keep your own assets. Tutela never holds your keys.",
      "The region block covers this site, not Base.",
    ]);
  });
  it("has no draft tag", () => {
    expect(termsPageHtml(terms)).not.toMatch(/draft|builder review/i);
  });
  it("shows the numbers of the limits it is given", () => {
    const html = termsPageHtml({ ...terms, limits: { bandCeilingBps: 250, feeBps: 10, tipMaxBps: 200 } });
    expect(html).toContain("up to 2.5% below");
    expect(html).toContain("at most 0.1% of the amount repaid");
    expect(html).toContain("at most 2% of the amount repaid");
  });
  it("links only to the start page (the name and Home), the footer links and the Basescan address it is given", () => {
    expect(links(termsPageHtml(terms)).sort()).toEqual(["/", "/", "/terms", "https://basescan.org", X_URL].sort());
    const url = "https://basescan.org/address/0x1111111111111111111111111111111111111111";
    expect(links(termsPageHtml({ ...terms, basescanUrl: url })).sort()).toEqual(["/", "/", "/terms", url, X_URL].sort());
  });
  it("ends with Home, a link to the start page, and has no Back link", () => {
    const html = termsPageHtml(terms);
    expect(html).toContain('<p><a href="/">Home</a></p></article>');
    expect(html).not.toContain(">Back<");
  });
});

describe("the layout of the region page and the Terms page", () => {
  const region = regionPageHtml("closed", NONE);
  const termsHtml = termsPageHtml(terms);
  it("shows the site name in the header as a plain link to the start page, on both pages", () => {
    for (const html of [region, termsHtml]) {
      expect(html).toMatch(/<header[^>]*><a class="mark" href="\/">Tutela<\/a><\/header>/);
    }
  });
  it("lines the header and the page up on one 1328 px column", () => {
    expect(region).toMatch(/header,main\{[^}]*max-width:1328px/);
  });
  it("puts the guard-off steps on a plate with numbered steps, the table inside it", () => {
    const plate = region.slice(region.indexOf('<section class="plate"'), region.indexOf("</section>"));
    expect(plate).toContain("<h2 id=\"off\">Turn the guard off without this site</h2>");
    expect(plate).toContain("<ol>");
    expect(plate).toContain("<table>");
    expect(region).toMatch(/counter-increment/);
  });
  it("keeps the pages plain: no script, no link tag, no image, no external stylesheet", () => {
    for (const html of [region, termsHtml]) expect(html).not.toMatch(/<script|<link|<img|@import|url\(/i);
  });
});

describe("the region page link preview tags", () => {
  const html = regionPageHtml("closed", { kind: "none" });
  it("has og and twitter tags with an absolute image, and the card summary_large_image", () => {
    expect(html).toContain('<meta property="og:image" content="https://usetutela.xyz/og.png">');
    expect(html).toContain('<meta property="og:title" content="Tutela">');
    expect(html).toContain('<meta property="og:description" content="A circuit breaker for your stock loan.">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<meta name="twitter:image" content="https://usetutela.xyz/og.png">');
  });
  it("is still a page with no script and no build asset", () => {
    expect(html).not.toMatch(/<script|_next\//);
  });
});

describe("the plain footer of the Terms and region pages", () => {
  it("has no Docs link: a blocked visitor would meet the region block on it", () => {
    expect(staticFooterHtml()).not.toContain("Docs");
    expect(regionPageHtml("closed", { kind: "none" })).not.toContain("/docs");
  });
});
