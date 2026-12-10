import { footerLinks, GITHUB_URL, US_LINE } from "@/lib/footerData";

/** The page footer from the design: the top line, then the start page footer's links and closed-regions line. */
export function SiteFooter({ github = GITHUB_URL }: { github?: string }) {
  return (
    <footer className="t-footer">
      <div className="t-footer-in">
      <span className="t-footer-base">
        <img className="light-only" src="/assets/base-square-blue.png" alt="" width={12} height={12} />
        <img className="dark-only" src="/assets/base-square-white.png" alt="" width={12} height={12} />
        Built on Base
      </span>
      <span>Tutela</span>
      </div>
      <div className="t-footer-in t-footer-more">
        {footerLinks(github).map((l) => (
          <a key={l.label} href={l.href}>
            {l.label}
          </a>
        ))}
        <span className="t-footer-us">{US_LINE}</span>
      </div>
    </footer>
  );
}
