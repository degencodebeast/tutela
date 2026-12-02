import { webBaseUrl } from "../lib/webPort";

// Playwright global setup: compile every page route once, one at a time, before any browser test starts. The dev server
// compiles a route on its first request and then tells connected pages to reload (Fast Refresh); with several workers
// opening new routes at once, pages reload under a running test, empty their fields and drop clicks. A request that
// answers (any status below 500) means the route is compiled; the wait is on that answer, not on a delay.
const staged = process.env.STAGED_BORROWER ?? "0x000000000000000000000000000000000000dEaD";
const guardLoan = process.env.STAGED_GUARD_BORROWER;
const borrowAccount = process.env.STAGED_BORROW_ACCOUNT;
const routes = [
  "/", "/health", "/loan", "/borrow", "/region", "/terms", `/health/${staged}`, `/loan/${staged}`,
  // The loan page controls: the page and its health-after route (the second staged loan, when there is one).
  ...(guardLoan ? [`/loan/${guardLoan}`, `/api/after/${guardLoan}?action=repay&reserve=7&amount=1`] : []),
  // The borrow screen: a new borrower (wallet only, no loan), its page and its borrow read.
  ...(borrowAccount ? [`/borrow/${borrowAccount}`, `/api/after/${borrowAccount}?action=borrow&reserve=7&amount=1`] : []),
];

export default async function warmUp(): Promise<void> {
  const base = webBaseUrl(process.env.TUTELA_WEB_PORT);
  for (const route of routes) {
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        const res = await fetch(`${base}${route}`, { redirect: "manual" });
        await res.arrayBuffer();
        if (res.status < 500) break;
      } catch {
        // the server is still starting or compiling; ask again
      }
      if (Date.now() > deadline) throw new Error(`warm-up: ${route} did not answer within 90 s`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
