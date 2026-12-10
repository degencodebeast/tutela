# Loan check

## Sub-features

- Address entry on the start page (the form at the bottom, `Wallet address` and `Check a loan`; the start page itself is checked by `web/e2e/landing.spec.ts`).
- Loan link at `/loan/<address>`.
- Health factor display.
- Receipt after a protect on the real guard (a second staged loan, armed, protected once by the keeper).

## How to get to it (user POV)

Open the start page, type a loan address in `Wallet address`, press `Check a loan`.

The form sends a GET to `/loan?address=<address>`, and `web/app/loan/page.tsx` redirects it to `/loan/<address>`. With no guard deployed (mainnet config only), the form sends the GET to `/health` instead, and `/loan` shows "Not deployed yet". The fork always has a guard, so verify drives the `/loan` route.

## Driving it with Playwright

`web/e2e/walking-path.spec.ts`, first and second test. Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: label `Wallet address`, button `Check a loan`, `data-testid` `health-factor` and `receipt`. Proof: URL ends with the address, health factor `1.10`, no receipt for that loan; then for the protected loan (`STAGED_PROTECTED`) receipt text `Receipt: protect run by` with a health factor after above the 1.15 trigger and a transaction hash, screenshot at `logs/verify/page-path.png`.

## Gotchas

- The loans are staged on the fork by `backend/bin/stage`; a real address has no staged loan. The protected loan is armed with `stage -arm` (the rule is written into the guard's storage and the approvals are direct calls, because an Anvil dev account cannot sign the setup on Base).
