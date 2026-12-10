# Loan guard

## Sub-features

- Setup: guarded stock, trigger, target, allowance, consent box, wallet check, two signatures, one transaction.
- Warning when the trigger is above the health factor now.
- Change rule (one transaction), top up (one signature, one transaction), turn guard off (one signature, one transaction).
- Guard status kinds, in the order of the `STATUS_KINDS` list in `web/app/loan/guardView.ts` (a list order, not a priority the page enforces): off, stopped (plate `Guard stopped`), approvals removed (`Guard cannot act`), not enough stock, allowance too low, stock paused, prices too old, stuck (`Protect stuck`), on. The switch word and sides: approvals removed, not enough stock and allowance too low press neither side and say `Guard cannot act`; stopped presses Off (`Guard stopped`); stock paused, prices too old, waiting and a stuck loan whose limit clears by itself (`cannotAct` waits) press On and say `Guard waiting`; the others press On (`Guard on`). A stuck loan with the slice cap (`cannotAct` cap) presses neither side, disables On and the banner names repaying. Banners for the first three start "The guard cannot act:". A stuck loan whose server field `cannotAct` is set (allowance, stock or cap) presses neither side; a missing field behaves as before. A loan whose stock the owner turned off for good (`cannotAct` stockOff, at any health factor and over any other status), presses neither side; On opens change stock, or is disabled when the loan has no other stock. A stock capped above 0 but under the smallest repay (`cannotAct` stockCapped) also presses neither side, with the word `Guard may not act`: a small repay may still run. After a setup the page line says on, on and waiting, or that the guard cannot act yet, never "The guard is on." beside Guard cannot act. On in the approvals removed state opens the two-step restore panel (off, then on again).
- An open tab reads the guard again by itself through `/api/guard/<address>`: at once when it opens (until then the word is `Checking the guard` and the plate `Checking`), about once a minute while it is visible, never while it is hidden, at once when it returns (also on the browser's focus, pageshow and online events), every 30 s after a failed read, and every 5 s for two minutes after a transaction. When a read fails, or from a turn-on or turn-off until a read that comes after it, neither side is pressed, the word is `Guard state not known`, the plate is `Not current` and the banner says that the state is not known. To see it, block `**/api/guard/**` in Playwright and turn the guard off.
- A sent transaction whose receipt cannot be read within 30 s (guard flows, repay, withdraw, supply, deposit and borrow) is not a failure: the notice `result-unknown` says that its result is not known yet and shows the transaction (a Basescan link on Base, the hash on a fork). The page looks for the receipt until it is known; for a turn-on or turn-off a guard read that shows it counts too. A wallet error after the send request counts as not known too, except a rejection or an error that comes before a send (for example too little ETH). The notice, and the lock, outlive the page (a link and Back, or a reload: `sessionStorage`, per loan and chain). `Check again` is the way out: a minute after the send, a read that works and no result unlock the page, and it says so. "Keep guard on" is not offered meanwhile, and the buttons of that form stay off: all guard flows, or repay, withdraw and supply, or borrow. A transaction that the user cancelled in the wallet counts as failed.
- What protect would do now (`rest-to-wallet`, `after-setrule`, "Protect would run now.") shows only while the guard can act and its state is known. The protect line at the end of the page also goes away when the guard's state changes after the page was loaded.
- Repay, withdraw (blocked when the health factor after is under 1.40) and supply.
- Error states: wallet rejected, transaction failed, wrong network.

## How to get to it (user POV)

Open `/loan/<address>` for a loan on the fork, press `Connect wallet`, fill the form and press `Turn guard on`.

## Driving it with Playwright

`web/e2e/loan-guard.spec.ts`, run by `./.claude/skills/verify/scripts/verify.sh`. The page gets a wallet from `window.ethereum`; the spec installs one that signs and sends on Anvil for the staged loan on Anvil dev account 3 (`STAGED_GUARD_BORROWER`). Handles: `data-testid` `guard-word`, `guard-plate`, `guard-banner`, `guard-message`, `flow-text`, `result-unknown`, `plate-*`, `health-after-value`, `withdraw-blocked`, `wrong-network`. Proof: each write sent by the page ends with the Builder Code suffix, read back from the chain. Screenshot: `logs/verify/loan-guard.png`.

## Gotchas

- Every Anvil dev account carries an EIP-7702 delegation on Base, so Aave refuses its signatures. The spec clears the code of its borrower on the fork (`anvil_setCode`).
- The spec sets up the second stock (AAPLc) with the fork-only stand-in token, as the stage command does for NVDAc.
- The page tests run on a production build (`next build`, then `next start`), after the fork deploy. No page is compiled during a test. A dev server reloaded pages under the tests, because every fork deploy rewrites files in `config/abi` while `next dev` watches `config/`.
