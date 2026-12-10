# Overnight gap

## Sub-features

- A panel below the health result on `/health/<address>` (`web/app/health/GapPanel.tsx`, data from `GET /api/gap`, `backend/internal/gap`). It shows for any address, with or without a loan.
- One row for each of the 8 stocks: the worst gap since Sep 1 as an absolute percent with its direction ("down" or "up"), the UTC date of the first update after the pause, and the prices "$before to $after".
- A gap is the move across one feed pause (Friday 20:00 to Sunday 20:00 New York time, and a full-day market closure, joined when adjacent), from the last update before the pause to the first update after it (`weekend.PauseWindows`). A weekend or a holiday is one gap.
- A stock that the loan holds says "you hold this stock". On an address with no loan nothing is marked.
- A stock whose history starts later than the others says "history from <date>".
- One line names the window and the source ("Chainlink feed data on Base, Sep 1 to Dec 1, 2026"), says that a weekend or holiday counts as one overnight move, and says "Past moves do not limit future ones."
- When the server cannot give the history the panel shows only "The overnight move history is not available right now." with no table.
- The numbers are the committed file `backend/internal/gap/gap-history.json`, rebuilt from public Base data by `backend/cmd/gaphistory` (reads `AnswerUpdated` logs of each stock's Chainlink aggregators; no round walk). The file also holds `largestFall`, the number the Friday warning reads.

## How to get to it (user POV)

Open `/health/<address>` for any address. Read the panel below the health panel.

## Driving it with Playwright

`web/e2e/gap.spec.ts` (read project). Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: region "Biggest overnight price move", `data-testid` `gap-row` (8), `gap-percent`, `gap-date`, `data-held`. Proof: the 8 rows equal the committed result file row by row, the window line and the "past gap" line are shown, one stock is marked on the staged loan (`NVDA`), none on an address with no loan, screenshot `logs/verify/gap-page.png`.

The verify run has a step for the gap history file. By default it prints "gap history bytes: skipped (set GAP_MAINNET_CHECK=1 for the mainnet read)" and only checks, with no network, that the embedded file parses and holds 8 stocks. With `GAP_MAINNET_CHECK=1` it instead reruns `go run ./cmd/gaphistory -check backend/internal/gap/gap-history.json` against Base mainnet (read only, about 11 min) and passes only when the rebuilt bytes equal the committed file. Run it for ticket 19's own Verify and after any change under `backend/cmd/gaphistory`, `backend/internal/gaphistory` or `backend/internal/gap`. `GAP_RANGE_SIZE` sets the block range of each log call (default 5000; 20000 is refused with HTTP 413).

## Gotchas

- The panel is the same on the fork and on mainnet: the data is a committed file, not a live read.
- A refresh to a later end date is a separate labelled run (`-to-latest`) and changes the file; refresh once before submission.
