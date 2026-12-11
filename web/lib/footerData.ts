/** The footer items every page shares: the start page footer, the app footer, and the plain region and Terms pages. */

export const X_URL = "https://x.com/use_tutela";

/** The public repository address. Empty while the repository is private: every GitHub link is then hidden. */
export const GITHUB_URL = "";

/** The line about the closed regions. It matches the region page and the Terms. */
export const US_LINE = "Not available in the United States or in countries under US sanctions.";

/** The footer links in order: Docs (a temporary redirect to the docs site, set in next.config.ts), Terms, GitHub, X. GitHub appears only for an https address. */
export function footerLinks(github: string): { label: string; href: string }[] {
  return [
    { label: "Docs", href: "/docs" },
    { label: "Terms", href: "/terms" },
    ...(/^https:\/\/\S+$/.test(github) ? [{ label: "GitHub", href: github }] : []),
    { label: "X", href: X_URL },
  ];
}
