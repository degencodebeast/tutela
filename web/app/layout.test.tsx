import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { themeInitScript } from "@/lib/theme";
import RootLayout, { metadata } from "./layout";

describe("root layout theme", () => {
  const html = renderToStaticMarkup(<RootLayout>{<main />}</RootLayout>);
  it("puts the theme script in the head, before the body, so it runs before the first paint", () => {
    const head = html.indexOf("<head>");
    const script = html.indexOf("<script");
    expect(head).toBeGreaterThanOrEqual(0);
    expect(script).toBeGreaterThan(head);
    expect(script).toBeLessThan(html.indexOf("<body"));
    expect(html).toContain(themeInitScript);
    expect(html.slice(script, html.indexOf("</script>"))).not.toMatch(/\b(async|defer|src)=/);
  });
});

describe("design.css theme rules", () => {
  const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
  it("keeps one copy of the dark token values (no dark block that repeats them)", () => {
    expect(css).toMatch(/--blueText: light-dark\(#0000FF, #4684FF\)/);
    expect(css).toMatch(/--bg: light-dark\(#FFFFFF, #0A0B0D\)/);
    expect(css).not.toMatch(/@media \(prefers-color-scheme: dark\) \{\s*\.tutela \{/);
  });
  it("lets data-theme beat the device setting both ways", () => {
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme: light dark/);
    expect(css).toMatch(/:root\[data-theme="light"\]\s*\{[^}]*color-scheme: light/);
    expect(css).toMatch(/:root\[data-theme="dark"\]\s*\{[^}]*color-scheme: dark/);
  });
  it("shows the light and dark images by the same rule", () => {
    expect(css).toMatch(/:root:not\(\[data-theme="light"\]\)[^{]*\.dark-only/);
    expect(css).toMatch(/:root\[data-theme="dark"\][^{]*\.dark-only/);
    expect(css).toMatch(/:root\[data-theme="dark"\][^{]*\.light-only/);
  });
});

describe("root layout metadata", () => {
  it("describes the site in one plain line", () => {
    expect(metadata.description).toBe("A guard for stock loans on Aave, on Base.");
  });
});

describe("link preview and icons", () => {
  it("names the site address, the large summary card and one 1200 x 630 image", () => {
    expect(String(metadata.metadataBase)).toBe("https://usetutela.xyz/");
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect(metadata.openGraph).toMatchObject({ images: [expect.objectContaining({ url: "/og.png", width: 1200, height: 630 })] });
  });
  it("has the icon files, and they exist in public", () => {
    for (const f of ["favicon.ico", "favicon.svg", "apple-touch-icon-180.png", "og.png"]) {
      expect(() => readFileSync(path.join(__dirname, "..", "public", f))).not.toThrow();
    }
    const icons = JSON.stringify(metadata.icons);
    expect(icons).toContain("/favicon.ico");
    expect(icons).toContain("/favicon.svg");
    expect(icons).toContain("/apple-touch-icon-180.png");
  });
  it("has a PNG of 1200 x 630", () => {
    const png = readFileSync(path.join(__dirname, "..", "public", "og.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });
});
