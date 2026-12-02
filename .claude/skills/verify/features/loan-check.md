# Loan check

## Sub-features

- Address entry on the start page.
- Loan link at `/loan/<address>`.
- Health factor display.
- Stub receipt after the staged protect.

## How to get to it (user POV)

Open the start page, type a loan address in `Loan address`, press `Check loan`.

The form sends a GET to `/loan?address=<address>`, and `web/app/loan/page.tsx` redirects it to `/loan/<address>`. With no guard deployed (mainnet config only), the form sends the GET to `/health` instead, and `/loan` shows "Not deployed yet". The fork always has a guard, so verify drives the `/loan` route.

## Driving it with Playwright

`web/e2e/walking-path.spec.ts`, first test. Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: label `Loan address`, button `Check loan`, `data-testid` `health-factor` and `receipt`. Proof: URL ends with the address, health factor `1.10`, receipt text `Stub receipt` with a transaction hash, screenshot at `logs/verify/page-path.png`.

## Gotchas

- The loan is staged on the fork by `backend/bin/stage`; a real address has no staged loan.
- The receipt is a stub until the guard contract is real. The page labels it so.
