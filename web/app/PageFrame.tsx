import type { ReactNode } from "react";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader, type NavPage } from "./SiteHeader";

/** The frame every built page shares: the themed wrapper, the header with its nav, the page, and the footer. */
export function PageFrame({ current, loanAddress, className, children }: { current: NavPage | null; loanAddress?: string; className?: string; children?: ReactNode }) {
  return (
    <div className={className ? `tutela ${className}` : "tutela"}>
      <SiteHeader current={current} loanAddress={loanAddress} />
      {children}
      <SiteFooter />
    </div>
  );
}
