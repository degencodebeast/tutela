import Link from "next/link";
import { ThemeToggle } from "./ThemeToggle";

/** The page header from the design. Only pages that exist are in the nav. */
export function SiteHeader({ current = "health" }: { current?: "health" | "judge" | null }) {
  return (
    <header className="t-header">
      <span className="t-logo">Tutela</span>
      <span className="t-base">
        <img className="light-only" src="/assets/base-square-blue.png" alt="" width={14} height={14} />
        <img className="dark-only" src="/assets/base-square-white.png" alt="" width={14} height={14} />
        Base
      </span>
      <span id="account-chip-slot" className="t-chip-slot" />
      <nav className="t-nav" aria-label="Pages">
        <Link href="/health" aria-current={current === "health" ? "page" : undefined}>
          Health
        </Link>
        <Link href="/judge" aria-current={current === "judge" ? "page" : undefined}>
          Verify
        </Link>
      </nav>
      <ThemeToggle />
    </header>
  );
}
