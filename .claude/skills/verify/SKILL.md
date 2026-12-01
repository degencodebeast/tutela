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
| heavy-job lock | `mkdir` on a lock folder (see Isolation) |
| fork start | `scripts/start-fork.sh` |
| guard deploy | `scripts/deploy-fork.sh` |
| page path | `scripts/page-path.sh` (stages a loan, runs the keeper once, starts the server, runs `web/e2e/walking-path.spec.ts`) |
| screenshot | copies `logs/walking-path.png` to `logs/verify/page-path.png` |
| skill scan | `scripts/scan.sh` |

Teardown runs on every exit: it stops the fork (`scripts/stop-fork.sh`) and removes the lock. Evidence in `logs/verify/` stays.

## Doctor (read-only, run first if anything looks off)

```bash
cast client --rpc-url http://127.0.0.1:8545 2>&1 | head -1   # an anvil answer means a fork is up
ls "$(git rev-parse --git-common-dir)/../.worktrees/HEAVY.lock" 2>&1   # a folder means another job holds the lock
test -n "$BASE_RPC_URL" && echo "fork source set"
```

If a fork answers and you did not start it, another job owns it: wait, do not kill it. The one fork port is 8545.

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

One fork port (8545) is shared by every checkout. `verify.sh` takes the lock folder `<git-common-dir>/../.worktrees/HEAVY.lock` (override with `VERIFY_LOCK_DIR`), retries every 60 s up to `VERIFY_LOCK_TRIES` times (default 10), and writes an owner line inside. It removes only a lock it created. Never delete another job's lock. Never run two verify runs at once on one machine. `verify.sh` refuses to run when a fork it did not start already answers on 8545, and it never stops that fork.

## Cleanup

Automatic on exit. After a crash, run `./scripts/stop-fork.sh` (it kills only the process in `logs/anvil.pid`, never by name), then remove the lock folder only if the owner file inside names your own run.

## Scan

`scripts/scan.sh` checks the skill folder for keys, provider RPC URLs, workspace paths and private names. Exit 0 and `scan: 0 hits` pass. Private names are read at run time from the git-excluded commit hook file (`PATTERN='...'` line); if that file is missing the scan fails. `scripts/scan.test.sh` proves the scanner finds each kind of leak, `scripts/start-fork.test.sh` proves the fork source stays out of the process arguments (alias in `foundry.toml`), and `scripts/verify.test.sh` proves the lock, teardown and evidence rules with fake fork scripts.
