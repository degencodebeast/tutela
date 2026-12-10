import { footerLinks, US_LINE } from "@/lib/landing";
import { ThemeSegments } from "./ThemeSegments";

/** The start page header from the design: the name, the three page anchors, the theme buttons and Open app; on a phone a Menu. */
export function LandingHeader() {
  return (
    <header className="tl-wrap tl-head">
      <a className="tl-mark" href="/" aria-label="Tutela, home">
        Tutela
      </a>
      <nav className="tl-nav" aria-label="Main">
        <a href="#how">How it works</a>
        <a href="#check">Check a loan</a>
        <a href="#verify">Verify</a>
      </nav>
      <div className="tl-headR">
        <ThemeSegments />
        <a className="tl-btn2s" href="/health">
          Open app
        </a>
        <details className="tl-menu">
          <summary>Menu</summary>
          <div className="tl-menuP">
            <a href="#how">How it works</a>
            <a href="#check">Check a loan</a>
            <a href="#verify">Verify</a>
            <ThemeSegments />
          </div>
        </details>
      </div>
    </header>
  );
}

/** The start page footer: the Base mark, Terms, GitHub when its address is set, X, and the closed-regions line. */
export function LandingFooter({ github }: { github: string }) {
  return (
    <footer className="tl-foot">
      <div className="tl-wrap tl-footIn">
        <span className="tl-built">
          <img className="light-only" src="/assets/base-square-blue.png" alt="" width={16} height={16} />
          <img className="dark-only" src="/assets/base-square-white.png" alt="" width={16} height={16} />
          Built on Base
        </span>
        {footerLinks(github).map((l) => (
          <a key={l.label} href={l.href}>
            {l.label}
          </a>
        ))}
        <span className="tl-us">{US_LINE}</span>
      </div>
    </footer>
  );
}
