# Weekend line

## Sub-features

- A panel under the health panel on `/health/<address>` (`web/app/health/WeekendPanel.tsx`, data from `backend/internal/weekend`). It only shows for an address that has a loan.
- Market closed: the line "The US market is closed. Aave's stock prices are frozen.", then all 8 stocks, one row each. The stocks the loan holds carry the tag "in your loan" (`AAPLc`, `AMZNc`, `GOOGLc`, `METAc`, `MSFTc`, `NVDAc`, `TSLAc`, `SPCXc`; the staged loan holds only `NVDAc`).
- Each row has Aave's frozen price and the weekend estimate with its signed change from Aave's price, one decimal. Source order (`weekend.Build`): the perp price first, then the Chainlink 24/7 feed for NVDA, TSLA and GOOGL only (`feed.go`), else the text "no weekend estimate for this stock".
- Each estimate has "updated N min ago" (or "updated under 1 min ago" in the first minute). A perp price is aged from its fetch; a Chainlink price from the feed's last update.
- Two labels, word for word: "estimate from perps, not a stock trade" and "the perp price lags on large moves".
- "Health factor at the estimate": every held stock with an estimate moves to it together. A held stock with no estimate stays at Aave's price and the page names it (`weekend-missing`). USDC collateral stays fixed (spec Q59 item 1).
- The link "Margin line at Aave's price" goes to `#margin-line`, the existing margin line of the health page. The panel never draws a second margin line.
- Market open: one line, "The US market is open. Aave prices are live.", and no rows. A failed read gives one plain line and the health page stays whole.
- The browser never calls a perp API, and the page never carries the stub address or the API token.

## How to get to it (user POV)

Open `/health/<address>` for a loan address. Read the panel below the health panel. Press `Margin line at Aave's price`.

## What a verify run shows (fork only)

A verify run does not show live prices or the real date. `scripts/page-path.sh` gives the server two fork-only values (the server ignores both outside fork mode):

- `TUTELA_PERP_API_URL`: a stub on `127.0.0.1`, port 8700 + (FORK_PORT - 8600) (8790 for FORK_PORT 8690), started with `backend/bin/perpstub -fixture backend/internal/weekend/testdata/metaAndAssetCtxs.json -omit NVDA`. Every perp price on screen is the recorded answer of 2026-12-02 (TSLAc `$422.39`), not a live mark.
- `TUTELA_NOW=2026-11-26T17:00:00Z`: a fixed Thanksgiving clock. The market is closed on any day the run happens, and the Chainlink feeds (last update at the pinned block) are about 17.5 h old, inside the 43.5 h age limit.

How a driver sees the Chainlink fallback: the stub leaves NVDA out, so the staged `NVDAc` row shows the Chainlink price (`$149.92`, shown as `(+0.0%)`, the same as Aave's price at the pinned block) with an age of about 1,050 min (1052 in a driven run), never "no weekend estimate". The other 7 rows show the perp price and "updated under 1 min ago". To see the "no weekend estimate for this stock" row, restart the stub with a stock that has no Chainlink feed in `-omit` (for example `-omit NVDA,AMZN`: the `AMZNc` row then shows that text). To see the note that names a held stock with no estimate, the loan must hold that stock; the staged loan holds only `NVDAc`, which always has a Chainlink price. To see the market-open line, start the server with `TUTELA_NOW` on a weekday in market hours (for example `2026-11-30T15:00:00Z`: the panel is the one open line and has no rows or margin link). Both need a server restart on the same fork; `page-path.sh` does neither.

## Driving it with Playwright

`web/e2e/weekend.spec.ts` (read project). Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: `data-testid` `weekend-panel`, `weekend-row` (8), `weekend-estimate`, `weekend-age`, `weekend-missing`, `weekend-health-factor`, `weekend-margin-link`; the text "in your loan". Proof: 8 rows, one "in your loan", both labels, 7 times "updated under 1 min ago", the NVDAc row with a Chainlink price and an age between 17 and 18 hours, the margin link `href="#margin-line"`, no panel for an address with no loan, screenshot `logs/verify/weekend-page.png`.

## Gotchas

- Run the page without `page-path.sh` and there is no perp source: the page shows "no weekend estimate for this stock" (or the Chainlink price for NVDA, TSLA, GOOGL). That is not a fault.
- The panel is a server read with a 3 s perp timeout. A slow or failed perp call falls to Chainlink for those three stocks and to no estimate for the rest.
