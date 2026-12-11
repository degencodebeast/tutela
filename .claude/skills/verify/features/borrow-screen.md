# Borrow screen

## Sub-features

- Entry at `/borrow`: a plate with the heading, the 1.40 limit, the eight stocks, the costs (the rate shows after connecting), `Connect wallet` and a link `Check a loan without a wallet`; no form. A connected wallet goes to `/borrow/<its address>`.
- Two tabs on `/borrow/<address>`: `Deposit and borrow` and `Withdraw`. Both share one withdraw lock: while a withdraw or a borrow is in flight or its result is unknown, the other button stays off. Not connected, the main button is `Connect wallet`. A wrong network shows a banner with `Switch network` above the panel. `Turn on the guard for this loan` links to the loan page.
- Deposit a stock and borrow USDC in one button (`Deposit and borrow`; only `Borrow` when nothing is deposited). The writes are the stock approval, the supply, the collateral switch (Aave does not turn it on at a supply) and the borrow.
- `Health factor after` from a simulation of the deposit and the borrow, read again right before the first write.
- The 1.4 page limit: a warning card above the button (`borrow-blocked`) says `This amount is too risky`, the health factor after and `Borrow less or deposit more.` (at or under 1.00: `Your loan could be liquidated right away.`); the button stays off. From 1.40 to 1.50 the card `borrow-risk` says `This leaves little room`, and `Tutela can step in below <trigger>` when the guard is on. The borrow-page Withdraw tab has the same card (`withdraw-blocked`, `withdraw-risk`, `Withdraw less.`). No card above 1.50 or while the number loads. Texts: `web/lib/riskWarning.ts`.
- Cost box: Aave's variable borrow rate (read from the Aave hub), the Tutela fee and the tip (from `docs/guard-limits.json`).
- The eligibility box (same text as the guard setup). Deposit, borrow and setup stay off until it is ticked.
- A retry sends only the missing step: the page reads what is already supplied and what is already switched on, and skips those (`BorrowPanel.tsx` submit, `sendDeposit` in `flows.ts`). It never supplies twice.
- After the borrow's last transaction has a successful receipt, the page goes on to `/loan/<address>` (a push: Back returns). There the card `Your loan is open` (`loan-opened`, once, from this tab's session mark, never from the URL; only after a borrow on a loan with no debt before it, and only while the guard is off; a wallet change ends the mark) has `Turn on the guard` (scrolls to and focuses `#guard-setup`) and `Skip for now`. A read behind the borrow shows `Opening your loan` until the debt shows, with a link after 8 s that opens the page without a full reload. `Turn on the guard for this loan` on the borrow page shows only with debt.

## How to get to it (user POV)

Open `/borrow`, press `Connect wallet` (in the header or in the prompt), tick the box, type a deposit and a borrow, press `Deposit and borrow`. On the loan page that opens, press `Turn on the guard` in the card, then `Turn on the guard` at the end of the form.

## Driving it with Playwright

`web/e2e/borrow.spec.ts`, run by `./.claude/skills/verify/scripts/verify.sh`. The staged new borrower is on Anvil dev account 4 (`STAGED_BORROW_ACCOUNT`, 10 stand-in NVDAc in its wallet, no loan). Handles: `deposit-amount`, `borrow-amount`, `borrow-blocked`, `borrow-message`, `health-after-value`, `cost-box`, `loan-opened`, `#guard-setup`. Proof: every write ends with the Builder Code suffix, read back from the chain; Aave's own health factor after the real writes equals the number shown before. Screenshots: `logs/verify/borrow.png`, `logs/verify/borrow-guard.png`.

The US block: `TUTELA_DEV_COUNTRY=US npx playwright test e2e/site-block.spec.ts` (own build and start) shows the region page on `/borrow` and `/borrow/<address>` and a 403 on the after route. Ticket 30 owns it; this screen has no US screen of its own.

## Gotchas

- Aave does not turn a supplied stock on as collateral. The page sends the switch itself (FORK_FACTS).
- The 7702 code of the dev account is cleared on the fork, as for the loan page.
