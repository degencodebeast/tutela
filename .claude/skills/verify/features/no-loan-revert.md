# No-loan revert

## Sub-features

- Revert reason of `protect` shown when the address has no loan.

## How to get to it (user POV)

Open `/loan/<address>` for an address with no stock loan on Aave.

## Driving it with Playwright

`web/e2e/walking-path.spec.ts`, second test. Proof: text `This wallet has no stock loan on Aave yet.` and `data-testid="revert-reason"` containing `The guard is off for this loan, so protect cannot run.` (the real guard's answer for an address with no rule).

## Gotchas

- Needs the server running (started by `scripts/page-path.sh`).
