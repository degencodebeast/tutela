import { footerLinks, US_LINE } from "@/lib/landing";
import { ThemeButton } from "./ThemeButton";

/** The start page header from the design: the name, How it works, Check a loan, the Verify page, the theme button and Open app (Your loan); on a phone a Menu. */
export function LandingHeader() {
  return (
    <header className="tl-wrap tl-head">
      <a className="tl-mark" href="/" aria-label="Tutela, home">
        <img className="t-logo-sym light-only" src="/assets/tutela-symbol-light.svg" alt="" width={30} height={30} />
        <img className="t-logo-sym dark-only" src="/assets/tutela-symbol-dark.svg" alt="" width={30} height={30} />
        Tutela
      </a>
      <nav className="tl-nav" aria-label="Main">
        <a href="#how">How it works</a>
        <a href="#check">Check a loan</a>
        <a href="/judge">Verify</a>
      </nav>
      <div className="tl-headR">
        <ThemeButton />
        <a className="tl-btn2s" href="/loan">
          Open app
        </a>
        <details className="tl-menu">
          <summary>Menu</summary>
          <div className="tl-menuP">
            <a href="#how">How it works</a>
            <a href="#check">Check a loan</a>
            <a href="/judge">Verify</a>
            <ThemeButton />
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
        <span className="tl-links">
          {footerLinks(github).map((l) => (
            <a key={l.label} href={l.href}>
              {l.label}
            </a>
          ))}
        </span>
        <span className="tl-us">{US_LINE}</span>
      </div>
    </footer>
  );
}
