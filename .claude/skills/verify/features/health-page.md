# Health page

## Sub-features

- Address entry at `/health`, and a link with the address at `/health/<address>`.
- Health factor, status word, rail, collateral and debt.
- Each stock's liquidation price with the percent drop, or "no single-stock liquidation price".
- The margin line.
- The weekend line (`WeekendPanel.tsx`): while the US market is closed, a panel under the health panel lists all 8 stocks, tags the loan's own stocks "in your loan", and shows each with Aave's frozen price and the weekend estimate (perp price first, then the Chainlink 24/7 feed for NVDA, TSLA and GOOGL, else "no weekend estimate for this stock"), the two labels "estimate from perps, not a stock trade" and "the perp price lags on large moves", and the health factor at the estimate: every stock the loan holds moves to its estimate together, a held stock with no estimate stays at Aave's price and the page names it, and USDC collateral stays fixed (spec Q59 item 1). While the market is open it says "The US market is open. Aave prices are live."
- A "Protect this loan" link to `/loan/<address>`. It shows only when a guard is deployed (`HealthResult.tsx`). The fork always has one.
- No loan: "This address has no loan on the Aave V4 stock market on Base." Bad input: "That is not a Base address." plus the rule that it starts with 0x and has 40 more characters (`web/app/health/[address]/page.tsx`).

## How to get to it (user POV)

Open `/health`, type a loan address in `Base address`, press `Check loan`. No wallet is needed.

## Driving it with Playwright

`web/e2e/health.spec.ts` and, for the weekend panel, `web/e2e/weekend.spec.ts` (read project; handles `weekend-panel`, `weekend-row`, `weekend-estimate`, `weekend-health-factor`; screenshot `logs/verify/weekend-page.png`). `scripts/page-path.sh` starts `backend/cmd/perpstub` (the recorded perp answer on its derived local port, with NVDA left out so the staged NVDAc shows the Chainlink price) and gives the server `TUTELA_PERP_API_URL` and `TUTELA_NOW` (Thanksgiving 2026, market closed, Chainlink feeds about 17.5 h old), both read in fork mode only, so no run calls the real API and the market is closed on any day. Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: label `Base address`, button `Check loan`, link `Protect this loan`, `data-testid` `health-factor`, `status`, `stock-row`, `liquidation-price`, `margin-line`, `collateral` and `debt`. Proof: health factor `1.10`, status `Under trigger`, one NVDAc row, margin line about `9.5%` (in the staged range), screenshot at `logs/verify/health-page.png`. The same file checks the 390 px fold rule (light and dark) and the focus ring.

## Gotchas

- The staged loan is one stock (NVDAc, stand-in token). The fork label is the visible sample-data tag.
- No share button or overnight gap yet; those belong to later tickets and are not drawn.
- The weekend panel needs the stub: a run of the page without `page-path.sh` has no perp source and shows "no weekend estimate for this stock" (or the Chainlink price for NVDA, TSLA, GOOGL).
