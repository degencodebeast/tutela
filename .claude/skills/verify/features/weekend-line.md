# Weekend line

## Sub-features

- A panel under the health panel on `/health/<address>` (`web/app/health/WeekendPanel.tsx`, data from `backend/internal/weekend`). It only shows for an address that has a loan.
- Feeds paused (Friday 20:00 to Sunday 20:00 New York time, and the evening before to 20:00 on a full-day market closure; early closes do not pause): the line "The US market is closed. Aave's stock prices are frozen.", then all 8 stocks, one row each. The stocks the loan holds carry the tag "in your loan" (`AAPLc`, `AMZNc`, `GOOGLc`, `METAc`, `MSFTc`, `NVDAc`, `TSLAc`, `SPCXc`; the staged loan holds only `NVDAc`).
- Each row has Aave's frozen price and the weekend estimate with its signed change from Aave's price, one decimal. Source order (`weekend.Build`): the perp price first, then the Chainlink 24/7 feed for NVDA, TSLA and GOOGL only (`feed.go`), else the text "no weekend estimate for this stock".
- Each estimate has "updated N min ago" (or "updated under 1 min ago" in the first minute). A perp price is aged from its fetch; a Chainlink price from the feed's last update.
- Two labels, word for word: "estimate from perps, not a stock trade" and "the perp price lags on large moves".
- "Health factor at the estimate": every held stock with an estimate moves to it together. A held stock with no estimate stays at Aave's price and the page names it (`weekend-missing`). USDC collateral stays fixed (spec Q59 item 1).
- The link "Margin line at Aave's price" goes to `#margin-line`, the existing margin line of the health page. The panel never draws a second margin line.
- Feeds live (any other time, including weekday evenings and nights when the US market is closed): one line, "Aave's stock prices are live.", no word "frozen", and no rows. A failed read gives one plain line and the health page stays whole.
- The browser never calls a perp API, and the page never carries the stub address or the API token.

## Friday warning and "Raise my trigger" (loan page)

- Window: the server decides it (`weekend.Service.Read`, from `PauseWindows` over the next 24 h): from 24 h before a feed pause starts until it ends. `GET /api/weekend/<address>` carries `warningWindow`, `pauseStart` and `pauseEnd` (RFC 3339 UTC), and builds the estimate inside the window even while the state is still `live`. The page computes no calendar.
- On `/loan/<address>` an amber banner (`data-testid="weekend-warning"`) shows only with a live rule (status On) and a health factor at the weekend estimate under the trigger plus 0.05. It states the pause times in New York time, the estimate and the trigger as numbers, and "The guard cannot act inside the price jump when the market reopens." It never says safe, guaranteed or insured.
- Button `Raise my trigger` (`raise-trigger`): disabled when the wallet cannot sign (not connected, wrong network, not the owner). It opens the existing Change rule form with the trigger set to the lower of the estimate plus 0.05 and the contract's largest trigger, and a target that fits (the borrower's own target, or the trigger plus the least gap). Both can be edited. The send is the existing `setRule` call: one transaction, no signature, no contract change.
- When that trigger would not be above the current one, the button is replaced by the line "Your trigger is already at or above the level this button would set." (`raise-trigger-none`).
- No live rule or no loan: no banner, no button.
- Verify: `TUTELA_VERIFY_NOW=2026-12-04T20:00:00Z ./.claude/skills/verify/scripts/verify.sh` (Friday 15:00 New York time, inside the warning window, 5 h before the pause). In that run `page-path.sh` serves NVDA in the perp stub too, because the Chainlink feeds are days old at that clock. Specs: the three tests added to `web/e2e/loan-guard.spec.ts` (banner with no button, the prefill and the setRule that raises the stored trigger, no banner after Turn guard off). Screenshots: `logs/verify/weekend-warning.png` (banner and button), `logs/verify/weekend-warning-confirmed.png` (the new trigger on the plate), `logs/verify/weekend-warning-none.png`. The default Thanksgiving clock is also inside a window (paused), so a default run shows the same banner.

## How to get to it (user POV)

Open `/health/<address>` for a loan address. Read the panel below the health panel. Press `Margin line at Aave's price`.

## What a verify run shows (fork only)

A verify run does not show live prices or the real date. `scripts/page-path.sh` gives the server two fork-only values (the server ignores both outside fork mode):

- `TUTELA_PERP_API_URL`: a stub on `127.0.0.1`, port 8700 + (FORK_PORT - 8600) (8790 for FORK_PORT 8690), started with `backend/bin/perpstub -fixture backend/internal/weekend/testdata/metaAndAssetCtxs.json -omit NVDA`. Every perp price on screen is the recorded answer of 2026-12-02 (TSLAc `$422.39`), not a live mark.
- `TUTELA_NOW=2026-11-26T17:00:00Z`: a fixed Thanksgiving clock. The feeds are paused on any day the run happens, and the Chainlink feeds (last update at the pinned block) are about 17.5 h old, inside the 43.5 h age limit.

How a driver sees the Chainlink fallback: the stub leaves NVDA out, so the staged `NVDAc` row shows the Chainlink price (`$149.92`, shown as `(+0.0%)`, the same as Aave's price at the pinned block) with an age of about 1,050 min (1052 in a driven run), never "no weekend estimate". The other 7 rows show the perp price and "updated under 1 min ago". To see the "no weekend estimate for this stock" row, restart the stub with a stock that has no Chainlink feed in `-omit` (for example `-omit NVDA,AMZN`: the `AMZNc` row then shows that text). To see the note that names a held stock with no estimate, the loan must hold that stock; the staged loan holds only `NVDAc`, which always has a Chainlink price. To see the live line, run verify with a second fixed clock: `TUTELA_VERIFY_NOW=2026-12-02T04:00:00Z ./.claude/skills/verify/scripts/verify.sh` (Tuesday 23:00 New York time; fork only, and the default stays Thanksgiving; the warning needs the Friday clock above). The panel is the one live line with no rows or margin link, and the screenshot is `logs/verify/weekend-live-page.png`. In that run the three paused-panel tests skip and the live test runs. To use the live clock on one server by hand, start it with `TUTELA_NOW` set and restart it. The stub restart needs the same fork; `page-path.sh` does not do it.

## Driving it with Playwright

`web/e2e/weekend.spec.ts` (read project). Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: `data-testid` `weekend-panel`, `weekend-row` (8), `weekend-estimate`, `weekend-age`, `weekend-missing`, `weekend-health-factor`, `weekend-margin-link`; the text "in your loan". Proof: 8 rows, one "in your loan", both labels, 7 times "updated under 1 min ago", the NVDAc row with a Chainlink price and an age between 17 and 18 hours, the margin link `href="#margin-line"`, no panel for an address with no loan, screenshot `logs/verify/weekend-page.png`.

## Gotchas

- Run the page without `page-path.sh` and there is no perp source: the page shows "no weekend estimate for this stock" (or the Chainlink price for NVDA, TSLA, GOOGL). That is not a fault.
- The panel is a server read with a 3 s perp timeout. A slow or failed perp call falls to Chainlink for those three stocks and to no estimate for the rest.
