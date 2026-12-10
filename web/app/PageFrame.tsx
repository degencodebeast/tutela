import type { ReactNode } from "react";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader, type NavPage } from "./SiteHeader";

/** The frame every built page shares: the themed wrapper, the header with its nav, the page, and the footer. The start page passes its own header and footer. */
export function PageFrame({ current, loanAddress, className, header, footer, walletConnectedOnly, children }: { current: NavPage | null; loanAddress?: string; className?: string; header?: ReactNode; footer?: ReactNode; walletConnectedOnly?: boolean; children?: ReactNode }) {
  return (
    <div className={className ? `tutela ${className}` : "tutela"}>
      {header ?? <SiteHeader current={current} loanAddress={loanAddress} walletConnectedOnly={walletConnectedOnly} />}
      {children}
      {footer ?? <SiteFooter />}
    </div>
  );
}
