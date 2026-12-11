---
name: verify
description: Drive the Tutela page path on a local Anvil fork of Base mainnet at the pinned block, the way a user does (address in, health factor shown, staged protect, receipt shown), and report pass or fail with a screenshot. Use to prove a page change works, or before calling a page ticket done.
---

# Verify the Tutela page path

One mode only: a local Anvil fork of Base mainnet at the block pinned in `config/tutela.json`. There is no testnet mode. Nothing here signs with a real key or touches mainnet: the fork is local, the deploy script has the fork address written in it, and the sender is an Anvil dev account.

## Run it

From the repository root (or a worktree), with the fork source set in the shell:

```bash
export BASE_RPC_URL=...   # your fork source; never paste it into a file or a log
./.claude/skills/verify/scripts/verify.sh
```

Exit 0 and a final `verify: PASS` mean every step is green. The script wraps the repository scripts and does not copy them:

| Step | Wraps |
|---|---|
| fork port and memory guard | `scripts/fork-port.sh` rule, then wait for `HEAVY_MEM_FREE_PCT` (see Isolation) |
| fork start | `scripts/start-fork.sh` |
| guard deploy | `scripts/deploy-fork.sh` |
| page path | `scripts/page-path.sh` (stages a loan, runs the keeper once, starts the API server, then Playwright, which runs `next build` and `next start` on the worktree's web port before any test; the page tests only read the built app) |
| gap history | by default, `go test ./internal/gap -run TestEmbeddedResultHasAllEightStocksAndAFall` (no network) and the line "gap history bytes: skipped (set GAP_MAINNET_CHECK=1 for the mainnet read)". With `GAP_MAINNET_CHECK=1`: `go run ./cmd/gaphistory -check` against Base mainnet, read only, about 11 min, pass = same bytes (see `features/overnight-gap.md`) |
| region block | `next start` only on the same build (`TUTELA_START_ONLY=1`, `TUTELA_DEV_COUNTRY=US`), then the US cases of `web/e2e/site-block.spec.ts` (no case may skip) |
| screenshot | copies the screenshots from `logs/` to `logs/verify/` |
| skill scan | `scripts/scan.sh` |

Teardown runs on every exit: it stops the fork (`scripts/stop-fork.sh`) and stops nothing else. Evidence in `logs/verify/` stays.

## Doctor (read-only, run first if anything looks off)

```bash
lsof -nP -iTCP:"${FORK_PORT:-8545}" -sTCP:LISTEN   # a listener means the port is busy (command name and pid only)
test -n "$BASE_RPC_URL" && echo "fork source set"
```

If the port is busy and you did not start the listener, another job owns it: do not kill it. Use your own port: 8545 is for the main checkout and the rehearsal, a ticket forks on 8600 plus its ticket number (`FORK_PORT=86NN`).

## Drive

The page path is the real user path in a headless Chrome (Playwright):

1. Open `/`, type the staged loan address in the field labelled `Wallet address`.
2. Press the button named `Check a loan`.
3. The page goes to `/health/<address>`. It shows the label `Replay on a copy of Base`, the health factor (`data-testid="health-factor"`, a number from 1.09 to 1.11, see `web/e2e/stagedHealth.ts`), and no receipt. The loan the keeper protected on the real guard (`STAGED_PROTECTED`) shows the receipt (`data-testid="receipt"`, text `Receipt: protect run by`, health factor after above 1.15, a 66-character transaction hash).
4. An address with no loan shows `This wallet has no stock loan on Aave yet.` and protect in plain words (`data-testid="revert-reason"`, `The guard is off for this loan, so protect cannot run.`).

To drive a new page, add a spec under `web/e2e/` and keep the same stable handles (labels, roles, `data-testid`). Each feature has its own spec there (see `features/`, one file per feature), and `npm run test:e2e` in `web/` runs them all. `scripts/page-path.sh` calls it.

Order in one verify session: deploy the fork once, then `next build`, then `next start`, then the tests. The page tests only read the built app; none of them builds or compiles. A build is a heavy job and falls under the memory floor (`wait_for_memory` runs before it). The region step serves the same build again with `next start` only; it never builds a second time.

Run time (this machine, fork port 8696): about 96 s for the whole `verify.sh` run before the Playwright change and 95 s and 99 s after it (two runs) (31 page tests: 58.7 s, then 1.1 min).

Parallel writes: `loan-guard.spec` and `borrow.spec` both write to one fork, and `loan-guard.spec` replaces the code of the shared AAPLc token. The config sets `workers: 1` and puts those two specs in a `write` project that depends on the `read` project. So no two spec files ever run at the same time, and the read specs run first. The staged loan is sized to 1.105 and accrues interest with wall time, so its page checks accept one named range (1.09 to 1.11, `web/e2e/stagedHealth.ts`) and do not depend on the order. Rule: a spec that must run in parallel gets its own dev account and never shares snapshot, revert or setCode on a shared contract.

## Evidence

- `logs/verify/page-path.png`: full-page screenshot of the loan page after the staged protect. Stable path. This is the done-line proof for page tickets.
- `logs/verify/health-page.png`: full-page screenshot of the health page for the staged loan.
- `logs/verify/weekend-page.png`: the weekend panel on the same page, with stub prices and the fixed clock (see Isolation).
- `logs/verify/loan-guard.png`: the loan page after the guard is on.
- `logs/verify/borrow.png` and `logs/verify/borrow-guard.png`: the borrow screen before the borrow, and the loan page the borrow goes on to, with the guard on.
- `logs/verify/region-page.png` and `logs/verify/terms-page.png`: the region page and the Terms page, seen as a US visitor. `logs/verify/region.log` holds the Playwright result of the region step.
- `logs/verify/page-path.log`: staged loan address, server and Playwright result lines.
- `logs/verify/deploy.log`, `logs/verify/scan.log`.

Fresh-log rule: every verify result comes from a run you start in your own session, with its exit code and its `verify: PASS` or `verify: FAIL` line. `verify.sh` deletes `logs/verify/` at the start, so the evidence folder always belongs to the last run. A log or screenshot you did not just make is not evidence. When you run it in a chain, write the output to a new file for each run, and never read an older file as the result.

Proof standards: use the real page path (typed address, button), not a direct API call; check the resulting state (health factor and receipt text), not only the final screen; any control that is not live carries a visible label. Sample or fork data must be labelled on the screen.

## Isolation

Each ticket forks on its own port: `FORK_PORT` unset means 8545 (main checkout and rehearsal), otherwise 8600 to 8699 (`scripts/fork-port.sh`). There is no global lock. `verify.sh` waits until the memory guard is free (`HEAVY_MEM_FREE_PCT` in `scripts/mem-floor.sh`: 30% or more "System-wide memory free percentage" from `memory_pressure`, fail closed), then refuses a busy port and never stops a fork it did not start. Never run two verify runs on one port. `REHEARSAL.lock` (`scripts/rehearsal-lock.sh`) is only for rehearsal 22 and the final gate run.

Perp price stub and fixed clock (fork only): what a verify run shows is not live. `scripts/page-path.sh` starts `backend/bin/perpstub` on `127.0.0.1` only, on port 8700 plus N, with N = FORK_PORT - 8600 (8545 gives 8700; FORK_PORT 8690 gives 8790). That range collides with no fork port (86NN), web port (30NN) or API port (80NN and 81NN). The stub refuses to start when its port is in use (exit 1, no reuse), and `page-path.sh` also refuses a busy stub port before it starts anything. The server gets `TUTELA_PERP_API_URL` for it and `TUTELA_NOW=2026-11-26T17:00:00Z` (Thanksgiving 2026: feeds paused, Chainlink feeds inside the age limit; `TUTELA_VERIFY_NOW` replaces the clock for one run, for a weekday-night live screenshot); both are read in fork mode only and ignored on any other run. So the prices on screen are a recording of 2026-12-02 and the date is a fixed holiday, not today. No run calls the real perp API.

The stub leaves NVDA out (`-omit NVDA`). A driver sees the Chainlink fallback on the staged loan's `NVDAc` row: a Chainlink price with an age of about 1,050 min, while the other 7 stocks show the perp price and "updated under 1 min ago". Details, and how to see the no-estimate row and the market-open line, are in `features/weekend-line.md`.

## Run from a clone or a scratch copy

A copy of the repository has no submodule folders, no `node_modules` and no commit hook file. Before the first run:

- `export GOFLAGS=-buildvcs=false` (a copy with no `.git` cannot stamp the Go build; keep `-mod=readonly` too: `GOFLAGS="-mod=readonly -buildvcs=false"`);
- copy `.git/hooks/private-scan.sh` from the main checkout to the same path in the clone (the git-excluded hook file). Without it, the skill scan step fails;
- link or copy `lib/forge-std` and `lib/openzeppelin-contracts` (a symbolic link is refused where git expects a submodule folder; copy the folder and delete the `.git` file in it), and link `web/node_modules`.

## Cleanup

Automatic on exit. After a crash, run `./scripts/stop-fork.sh` (it kills only the process in `logs/anvil.pid`, never by name).

## Scan

`scripts/scan.sh` checks the skill folder for keys, provider RPC URLs, workspace paths and private names. Exit 0 and `scan: 0 hits` pass. Private names are read at run time from the git-excluded commit hook file (`PATTERN='...'` line); if that file is missing the scan fails. `scripts/page-isolation.test.sh [portA portB]` proves two page runs at once reach only their own API (heavy; the default ports are 8670 and 8671, and `PAGE_ISOLATION_PORT_A` and `PAGE_ISOLATION_PORT_B` also set them). `scripts/scan.test.sh` proves the scanner finds each kind of leak, `scripts/start-fork.test.sh` proves the fork source stays out of the process arguments (alias in `foundry.toml`), and `scripts/verify.test.sh` proves the port, memory guard, teardown and evidence rules with fake fork scripts, `scripts/with-fork.test.sh` proves the fork wrapper, `scripts/fork-hang.test.sh` proves stop-fork TERM then KILL, the live pid-file refusal and the upstream settings, `scripts/solidity-port.test.sh` proves the Solidity fork helper and the "no createSelectFork outside the helper" rule, and `scripts/fork-safety.test.sh` proves the memory guard, `REHEARSAL.lock` and the timeout rerun.
