import Link from "next/link";
import { HeaderWallet } from "./HeaderWallet";
import { ThemeButton } from "./ThemeButton";

export type NavPage = "health" | "loan" | "borrow" | "judge";

/**
 * The page header from the design: the name, then the Base mark, the theme button and the site wallet at the far right (Connect wallet,
 * or the chip with its menu) on the top row,
 * then the four pages: Your loan, Borrow, Verify and Check a loan (/health). Your loan needs an address: a page that knows the loan's address links to it, and every other
 * page links to /loan, which asks for one.
 */
export function SiteHeader({ current = null, loanAddress, walletConnectedOnly = false }: { current?: NavPage | null; loanAddress?: string; walletConnectedOnly?: boolean }) {
  const items: { page: NavPage; href: string; label: string }[] = [
    { page: "loan", href: loanAddress ? `/loan/${encodeURIComponent(loanAddress)}` : "/loan", label: "Your loan" },
    { page: "borrow", href: "/borrow", label: "Borrow" },
    { page: "judge", href: "/judge", label: "Verify" },
    { page: "health", href: "/health", label: "Check a loan" },
  ];
  return (
    <header className="t-header">
      <Link className="t-logo" href="/">
        <img className="t-logo-sym light-only" src="/assets/tutela-symbol-light.svg" alt="" width={28} height={28} />
        <img className="t-logo-sym dark-only" src="/assets/tutela-symbol-dark.svg" alt="" width={28} height={28} />
        Tutela
      </Link>
      <div className="t-head-right">
        <span className="t-base">
          <img className="light-only" src="/assets/base-square-blue.png" alt="" width={14} height={14} />
          <img className="dark-only" src="/assets/base-square-white.png" alt="" width={14} height={14} />
          <span className="t-base-word">Base</span>
        </span>
        <ThemeButton />
        <HeaderWallet connectedOnly={walletConnectedOnly} />
      </div>
      <nav className="t-nav" aria-label="Pages">
        {items.map((i) => (
          <Link key={i.page} href={i.href} aria-current={current === i.page ? "page" : undefined}>
            {i.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
