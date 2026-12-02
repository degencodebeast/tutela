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
| screenshot | copies `logs/walking-path.png` to `logs/verify/page-path.png` |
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

1. Open `/`, type the staged loan address in the field labelled `Loan address`.
2. Press the button named `Check loan`.
3. The page goes to `/loan/<address>`. It shows the label `Replay on a copy of Base`, the health factor (`data-testid="health-factor"`, `1.10`), and the stub receipt (`data-testid="receipt"`, text `Stub receipt`, health factor, a 66-character transaction hash).
4. An address with no loan shows `This address has no loan on the spoke.` and the revert reason (`data-testid="revert-reason"`, `NoLoan(`).

To drive a new page, add a spec under `web/e2e/` and keep the same stable handles (labels, roles, `data-testid`). Page tickets extend `web/e2e/walking-path.spec.ts`; `scripts/page-path.sh` runs every spec in that folder. See `features/` for one file per feature.

## Evidence

- `logs/verify/page-path.png`: full-page screenshot of the loan page after the staged protect. Stable path. This is the done-line proof for page tickets.
- `logs/verify/health-page.png`: full-page screenshot of the health page for the staged loan.
- `logs/verify/page-path.log`: staged loan address, server and Playwright result lines.
- `logs/verify/deploy.log`, `logs/verify/scan.log`.

Proof standards: use the real page path (typed address, button), not a direct API call; check the resulting state (health factor and receipt text), not only the final screen; any control that is not live carries a visible label. Sample or fork data must be labelled on the screen.

## Isolation

Each ticket forks on its own port: `FORK_PORT` unset means 8545 (main checkout and rehearsal), otherwise 8600 to 8699 (`scripts/fork-port.sh`). There is no global lock. `verify.sh` waits until the memory guard is free (`HEAVY_MEM_FREE_PCT` in `scripts/mem-floor.sh`: 30% or more "System-wide memory free percentage" from `memory_pressure`, fail closed), then refuses a busy port and never stops a fork it did not start. Never run two verify runs on one port. `REHEARSAL.lock` (`scripts/rehearsal-lock.sh`) is only for rehearsal 22 and the final gate run.

## Cleanup

Automatic on exit. After a crash, run `./scripts/stop-fork.sh` (it kills only the process in `logs/anvil.pid`, never by name).

## Scan

`scripts/scan.sh` checks the skill folder for keys, provider RPC URLs, workspace paths and private names. Exit 0 and `scan: 0 hits` pass. Private names are read at run time from the git-excluded commit hook file (`PATTERN='...'` line); if that file is missing the scan fails. `scripts/scan.test.sh` proves the scanner finds each kind of leak, `scripts/start-fork.test.sh` proves the fork source stays out of the process arguments (alias in `foundry.toml`), and `scripts/verify.test.sh` proves the port, memory guard, teardown and evidence rules with fake fork scripts, `scripts/with-fork.test.sh` proves the fork wrapper, `scripts/fork-hang.test.sh` proves stop-fork TERM then KILL, the live pid-file refusal and the upstream settings, `scripts/solidity-port.test.sh` proves the Solidity fork helper and the "no createSelectFork outside the helper" rule, and `scripts/fork-safety.test.sh` proves the memory guard, `REHEARSAL.lock` and the timeout rerun.
