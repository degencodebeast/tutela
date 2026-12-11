# Tutela

A guard for USDC loans against tokenized stocks on Aave V4 on Base.

When a loan falls under its trigger, anyone can run protect. The guard repays part of the loan with a flash loan, sells a limited part of one chosen stock above a minimum price, and returns the unsold stock to the loan. The borrower does not need to be online.

On Aave V4's stock market on Base, no loan automation we found works from a plain wallet: the main tool we found needs its own smart wallet there. Tutela works from a plain wallet. The borrower signs once, through Aave, and can switch the guard off with one wallet call.

**A real case.** On 2026-11-20 at 13:22 UTC, a loan on the Aave stock market on Base was liquidated. It held AAPLc. A liquidator repaid 1,344.44 USDC of its debt. The loan lost stock worth about 66.54 USD more than that debt, a bonus of 4.95%. In our replay of past prices, the loan was already under a 1.15 trigger at least one day before. This loan did not use Tutela. Replay estimate: a Tutela guard would have cost about 4.29 USD, and at most 37.23 USD in the worst case the minimum sale price allows. It is an estimate, not a promise. [See the liquidation on Basescan](https://basescan.org/tx/0xd021272e0dc66329c612ba8d0de7ef5ae77c60a8df0ce625302341d23a2a1058).

<!-- TODO (mainnet): add the two liquidation counts to the line above after a fresh recount. -->

**Status.** The guard contract is deployed on Base mainnet at `0x4542E059B49391e515977D17F1E1E17bEcF8E493`, and its source is verified on Basescan. The deployed code passed the check against the build and all 28 constructor values passed. The keeper runs on mainnet since 2026-12-10. No protect has run on mainnet yet. Each row that needs one says "not yet" in [docs/technical-checks.md](docs/technical-checks.md). Terms: [GLOSSARY.md](GLOSSARY.md). Decisions: [docs/adr/](docs/adr/). Source: [github.com/degencodebeast/tutela](https://github.com/degencodebeast/tutela).

## Technical checks

Every command, hash, test seam, measured number and mainnet transaction is in [docs/technical-checks.md](docs/technical-checks.md): the two-minute checks, the verify table, the measured numbers and the mainnet transactions. The site's Verify page (`/judge`) is the short version, with the same recorded test run.

## Contents

1. [Technical checks](docs/technical-checks.md)
2. [Judge bar: criteria to evidence](#judge-bar-criteria-to-evidence)
3. [Run it on a copy of Base](#run-it-on-a-copy-of-base)
4. [What the guard enforces, and what Aave enforces](#what-the-guard-enforces-and-what-aave-enforces)
5. [Owner powers](#owner-powers)
6. [Measured numbers](docs/technical-checks.md#measured-numbers)
7. [Replay of past liquidations](#replay-of-past-liquidations)
8. [Stated limits](#stated-limits)
9. [Who can use the site](#who-can-use-the-site)
10. [Takeover Book and buyer pool (next)](#takeover-book-and-buyer-pool-next)
11. [Not in this release](#not-in-this-release)

## Judge bar: criteria to evidence

The Official Rules (section 7) say a panel scores "the criteria included on the Quest Page", weighted equally unless the page sets weights. The Quest Page lists no criteria. The only published statement is in the sponsor's launch thread of 2026-11-05 ([thread](https://x.com/base/status/2118282380683206951)): "How projects will be judged: 50% Traction: real usage, verified onchain. 25% Product: utility, creativity, execution. 25% Build in public: dated progress posts and community growth." The rules point to criteria the page does not list, so we treat 50/25/25 as the sponsor's stated intent, not a confirmed rule. Rules rechecked before submission.

| Criterion | Evidence | Link |
| --- | --- | --- |
| Traction: real usage, verified onchain | Real protect count, with builder tests labelled and never counted | not yet |
| Product: utility, creativity, execution | The guard acts while the borrower is offline; every limit is stated below; every number has a test | [FORK_FACTS.md](FORK_FACTS.md), [contracts/test/](contracts/test/) |
| Product: the page | Health page, borrow screen and loan page, each labelled when it shows fork data | [web/app/](web/app/) |
| Build in public: dated progress posts | not yet | not yet |

### Source verification

| Where | Link |
| --- | --- |
| Basescan | [Guard 0x4542E059B49391e515977D17F1E1E17bEcF8E493](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |

### Loan test proof

A test loan by the builder on Base. Each step links its transaction on Base. Every row is labelled "builder test". These rows are the builder's own test, not users. This table and the Verify page both read [docs/loan-test-proof.json](docs/loan-test-proof.json); a test keeps them equal.

| Step | What it shows | Basescan | Label |
| --- | --- | --- | --- |
| Buy | The builder buys a stock token with USDC on Base. | [0x6642d3eae72f786b8ab87a792a9b9cbd97f53e3d1e6f45dbd363e442e6f7c861](https://basescan.org/tx/0x6642d3eae72f786b8ab87a792a9b9cbd97f53e3d1e6f45dbd363e442e6f7c861) | builder test |
| Deposit | The builder deposits the stock token in Aave as collateral. | [0x68ab9513de2d1773020427f9dbf263b8b25f816f139fa3df6b4d3bd55081cc57](https://basescan.org/tx/0x68ab9513de2d1773020427f9dbf263b8b25f816f139fa3df6b4d3bd55081cc57) | builder test |
| Borrow | The builder borrows USDC against it. | [0x6505186f8e0089508e55e9b48abb215bd214fbd1ad9c6623a3e5d54e84c7f50b](https://basescan.org/tx/0x6505186f8e0089508e55e9b48abb215bd214fbd1ad9c6623a3e5d54e84c7f50b) | builder test |
| Guard on | The builder turns on the guard, so Tutela can repay some or all of the loan if it falls under the trigger. | [0x15986cfb022c152dd807287f7d05e5dd34198040e65716f04d4f329d7b6ebb7e](https://basescan.org/tx/0x15986cfb022c152dd807287f7d05e5dd34198040e65716f04d4f329d7b6ebb7e) | builder test |
| Set off the rescue | The builder borrows a little more USDC directly on Aave, so the health factor falls below the trigger. No price fell. | [0xd97a24809287122c8c2bf4837fa394a4cd44fedcddc9811f630f585481c6fcd4](https://basescan.org/tx/0xd97a24809287122c8c2bf4837fa394a4cd44fedcddc9811f630f585481c6fcd4) | builder test |
| Rescue | Repaid the full loan. We borrowed a little more on Aave to set it off; no price fell. | [0x2b2569640d4e19a126fb6cf0843a0ebae4bbdda736f9e92f43962abfcfea529b](https://basescan.org/tx/0x2b2569640d4e19a126fb6cf0843a0ebae4bbdda736f9e92f43962abfcfea529b) | builder test |

### For agents

[llms.txt](llms.txt) points an agent to this README, the verify commands and the judge page.

## Run it on a copy of Base

Everything below runs on a local Anvil copy of Base mainnet at a pinned block: **62,300,000** (2026-11-25 23:46:15 UTC), set in [config/tutela.json](config/tutela.json). Anything shown from it is labelled "Replay on a copy of Base".

Tools: Foundry (forge, anvil, cast) with solc 0.8.30, Go 1.26, Node 24.

| Step | Command |
| --- | --- |
| Start the fork (reads the fork source from `BASE_RPC_URL`, never prints it) | `./scripts/start-fork.sh` |
| Build contracts, server and keeper, page | `./scripts/build.sh` |
| Deploy the current guard to the fork | `./scripts/deploy-fork.sh` |
| Contract, server and keeper tests | `./scripts/test.sh` |
| Walking path through the page | `./scripts/page-path.sh` |
| Stop the fork | `./scripts/stop-fork.sh` |

`./scripts/deploy-fork.sh` has the host `127.0.0.1` written in it, takes only a port from `FORK_PORT` (8545 when unset, otherwise 8600 to 8699) and reads no RPC variable, so it cannot reach mainnet. `./scripts/with-fork.sh <command>` starts a fork, runs the command and always stops the fork.

The shared config in [config/](config/) (guard address, guard ABI, fork or mainnet mode, Builder Code) is read by the server, the page and the keeper. The Builder Code there is a marked test value. The real guard is named by two keys in [config/tutela.json](config/tutela.json): `deployment` (the file `config/deployments/fork.json`, which holds the guard address and deploy block) and `guardAbi` (`config/abi/TutelaGuard.json`, equal to `forge inspect TutelaGuard abi`). Mainnet: [config/tutela.mainnet.json](config/tutela.mainnet.json) names the same two keys; its `deployment` is `config/deployments/mainnet.json` (the guard `0x4542E059B49391e515977D17F1E1E17bEcF8E493`, deploy block 68,584,132).

Status: the real guard runs on the fork copy of Base. The keeper watches every loan with an active rule, simulates protect before each send and sends it from its own key file.

Fork-only limit, fixed on the fork: in one traced run, the page asked for the receipt while the transaction was still pending, got no receipt, and then waited for a new block that never came, because the fork mined a block only when a transaction arrived. `./scripts/start-fork.sh` now starts Anvil with `--block-time 1 --mixed-mining`: a transaction is still mined at once, and an empty block is also mined every second. Tests: `web/lib/receiptWait.test.ts` replays the answers of the traced run (the wait hangs with no block timer and ends with one); `.claude/skills/verify/scripts/start-fork.test.sh` checks that an idle fork mines blocks and a sent transaction is still mined at once; the page-isolation test passed 20 of 20 runs with the timer. A page read that the page cancels itself is answered 499 (client closed request), not 502 (`backend/internal/server/clientclosed_test.go`), and the isolation check lists 499s without failing them and still fails on any other non-200. This does not apply to Base mainnet, where blocks come on their own.

## What the guard enforces, and what Aave enforces

- Aave enforces the Taker withdraw allowance, the missing borrow rights, revoke, and its own health rules.
- Tutela's contract enforces trigger, target, caps, cooldown, floor, band and fee.

The guard never holds borrow rights and holds no tokens after any call. It is not upgradable ([contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol), lines 15 to 27).

Fixed values in the contract (same file, lines 94 to 126):

| Value | Setting |
| --- | --- |
| Trigger | 1.12 to 1.35 |
| Target | at least 0.05 above the trigger, at most 1.60 |
| Fee | 0.1% of the repay |
| Tip | 0.1% share of the repay, at most 25 USDC; minimum tip 0.10 USDC (see [Owner powers](#owner-powers)) |
| Minimum repay | 5 USDC |
| Price window (TWAP) | 60 seconds |
| Budget window | 2 minutes: all repays for one borrower add up to at most the stock's slice cap |
| Full cooldown | 15 minutes after a protect reaches the target |
| Band ceiling | 2.5% of the slice sold |

The page limit of 1.4 on borrow and withdraw is a page rule, not a contract rule.

## Owner powers

All of them, from [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol):

| Power | Function | Bound |
| --- | --- | --- |
| Lower a slice cap (0 turns that stock off) | `lowerSliceCap` (line 320) | a raise reverts |
| Lower the fee | `lowerFee` (line 313) | a raise reverts |
| Change the minimum tip | `setMinTip` (line 329) | between 0.05 and 1.00 USDC |
| Hand over or give up ownership | two-step transfer; renounce | renounce ends every power above for good |

The owner cannot raise a cap or the fee, change a pool or the fee recipient (both are fixed at deploy, [ADR 4](docs/adr/0004-pools-and-fee-recipient-fixed-at-deploy.md)), move funds or upgrade the contract.

If a pool fails, redeploy the guard. Users then revoke the old one and set up again.

## Replay of past liquidations

Label: **an estimate, by my count, read from Base mainnet history; not a forecast.**

Method: all 47 liquidations on Aave V4's stock market on Base, blocks 51,478,830 to 61,764,831. For each one, the guard's fee, tip and floor rules were applied at the block before the liquidation, with a quote of the stock's pool at that block. For the 31, it assumes each borrower had the guard on with the 1.15 trigger and enough withdraw allowance; none of them used Tutela. It also assumes the guard repaid what the liquidator repaid; the real guard sizes its own repay.

- By my count, the guard could have acted in 31 of the 47.
- In those 31, the guard would have cost about 1% of the debt (median), against about 5% of the debt lost to the liquidation bonus (median).
- In 16 it could not help:
  - 7 had no pool or too thin a pool: 5 came before the stock pools existed, and in 2 the pool could not deliver the USDC needed;
  - 6 fell below the floor in one move;
  - 3 came from the borrower's own action (a borrow or a collateral withdraw) seconds before the liquidation.
- A fast price jump can skip past the floor. When that happens, the guard does not sell, and the liquidation goes ahead.
- The guard does not sell when the pool fee is 2.5% or more. Aerodrome raises its fee when prices move fast, up to 5%. In a very fast drop the guard can wait until the fee falls, and the loan can be liquidated in that time. Below 2.5%, a higher fee leaves less room for price impact, so the keeper sells smaller slices. On 2026-12-09, with the pool at the oracle price, a full-cap slice still filled up to a pool fee of 0.18% (AAPLc) to 2.19% (MSFTc). For TSLAc the full cap did not fill even at a normal fee, so the keeper sold smaller slices. See FORK_FACTS.
- The loans were small (median debt 21.31 USD), so the dollar totals are small. They say nothing about larger loans.

## Stated limits

Each limit is stated on the page too.

**Protection**

- Protect below health factor 1 is a race with liquidators. It works only if the repay, then the withdraw, leaves the health factor at or above 1: a loan at 0.97 is rescued when sized to 1.02 and refused when sized to 0.995 ([FORK_FACTS.md](FORK_FACTS.md), Aave section, line 16; stand-in token).
- By my count, the guard could have acted in 31 of 47 past liquidations. In 16 it could not: 7 had no pool or too thin a pool, 6 fell below the floor in one move, and 3 came from the borrower's own action seconds earlier. If its capped slice cannot bring the loan back above health factor 1.0, the guard says "cannot act". It never sells below your floor to try. See [Replay of past liquidations](#replay-of-past-liquidations).
- When the guard says "cannot act" for a loan under 1.0, the banner names the limit that binds and what you can do: the guard limit, so raise it; the guarded stock deposited, so deposit more; or the slice cap, which you cannot change (only the guard's owner can, with `lowerSliceCap`), so repay part of the loan. When the caller's amount or the volume budget left in the window binds, the banner says that the guard waits and tries again.
- A loan with less than one minimum slice of the guarded stock (5 USDC of repay) is treated as guard off: protect refuses `RepayBelowMinimum`.
- Thin pool: the guard may fail to sell, and it alerts.
- The band ceiling is the largest loss a sandwich can take on one slice, because an attacker can raise a dynamic pool fee and so widen the band to the ceiling. That is 2.5% of the slice sold, on an open market. A large loan sold in N slices can lose up to the band ceiling on each slice.
- Fee spike: if the base band plus the pool's fee passes the ceiling, protect refuses and waits until the fee falls. It fails closed: the loan is not protected while it waits.
- After a sudden drop, protect waits until the price average catches up, about one window after a single jump. In a steady fall faster than about 2 x band per window, protect cannot run for the whole fall. The worst measured 5-minute fall was 8.09% (GOOGLc). Loans that a fall pushes under health factor 1 lose that race. The minimum trigger of 1.12 keeps a margin above the worst measured 15-minute fall.
- Blocking by price: an attacker who holds the pool high for part of a window, then drops it, can block protect for about one window, at real cost. This matters most below health factor 1.
- A push below the floor just before a protect call makes it revert. On Base this needs the attacker to see the call before it lands, because there is no public mempool (not verified).
- After an up-move with no oracle update, a sandwich can take up to the price-average lag plus the band.
- A split or multiplier change on a stock without an Aave pause: the price average holds the floor at the real pool price, but Aave's wrong price may still invite liquidators.
- Stock put back after a sale still counts against the Taker allowance (Aave counts the full withdrawal, about 2% more than sold per slice). The default allowance is all the guarded stock, and the loan page offers a top-up.
- A fixed 2-minute window can let almost two caps repay within 1 second across a window edge. At block 62,300,000 (2026-11-25) no pool filled a second slice at the cap; at block 68,199,639 (2026-12-09), at the deploy caps, none did ([FORK_FACTS.md](FORK_FACTS.md), "The budget window" and "Deploy caps").
- If another collateral stock of the loan is paused by Aave or its price feed is stale, Tutela refuses to act and shows why. A stranger can add a tiny amount to an empty stock of your loan to make this happen during an Aave pause. Turning off an unused stock as collateral prevents this: after a stranger supplies 1 unit, the collateral flag stays off and a pause of that stock does not stop protect. Fork-tested on a stand-in token ([contracts/test/TutelaGuardRefusals.t.sol](contracts/test/TutelaGuardRefusals.t.sol), `test_flagTurnedOff_*`); confirmed on mainnet: not yet. Valuing a paused stock at 0 in sizing is a post-hackathon fix.
- Aave permits: a borrower who signs Aave permits for the guard outside the page, on another nonce key, can leave an allowance that a later revoke does not clear. The page uses one key.

**Keeper and tip**

- The Tutela keeper has one protect in flight per keeper account. The next protect waits until that one is mined, or its replacement or its cancel is mined. Waiting loans go lowest health factor first, and each wait is logged. A protect held at the keeper's fee cap, or after its last fee bump, stays in flight, so every other loan of that keeper account keeps waiting: the keeper raises a stuck alert and does not send above the cap.
- A keeper call cut below the full size (a small loan in a fast fall) earns only the 0.1% share, with no minimum tip. That can be below its gas, so third-party keepers may skip it. Tutela's own keeper still sends it. Measured: a cut 5 USDC call uses 1,311,184 execution gas, costs 0.011260 USDC and tips 0.005 USDC ([FORK_FACTS.md](FORK_FACTS.md), line 239; test `test_cutFiveUsdcCall_tipIsUnderItsGas`).
- A remainder under the 5 USDC minimum repay waits for the next window, at most 2 minutes, except a remainder that is the full debt or the repay to target. Any caller can leave such a remainder; the borrower loses up to 2 minutes of protection ([FORK_FACTS.md](FORK_FACTS.md), line 275).
- A small protect costs about 1.3M execution gas. Its 0.10 USDC tip stops covering the L2 cost above a base fee of about 0.044 gwei, 8.9 times the pinned block's.

**Weekend and feeds**

- Weekend: from the Friday close until the oldest feed passes 25 hours (usually on Saturday), protect can run with the floor as the only guard. Loss can reach the price-average lag plus the band, and more if the pool is held down for a whole window. After that, protect is refused until the reopen. Nothing here claims weekend protection beyond that.
- Aave Base may move to 24/7 Chainlink feeds. Then the freeze ends.
- Coinbase's transfer policy can block the guard or the borrower with no notice. Protection then stops: the flash loan reverts and funds are not trapped.

**Tokens**

- The stock tokens are Coinbase B20 tokens. The issuer can, with no timelock: pause transfers; block an address and burn a blocked address's tokens; mint new tokens; change the share multiplier. If they pause or block the guard or the pool, protect reverts and the loan does not change.
- If your wallet is blocked and the unsold stock cannot go back into the loan, protect reverts.
- Dividends and splits change the multiplier, not your balance. The price feed and the multiplier must move together; Tutela cannot check this.
- Circle can pause USDC, block addresses and upgrade USDC. If USDC blocks the fee address, protect stops until the owner sets the fee to zero for good.

**Guard off, and access**

- Emergency stop without the Tutela site: one call from the wallet that holds the loan (for example on Basescan). On Aave's TakerPositionManager `0x8481204E528735aF2F3391AD98f36E757A56D695`, call `approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount)` with spoke `0x17905Db0e4A3514467539956c084180616AE7B8D`, the reserve id of the guarded stock (AAPLc 0, AMZNc 1, GOOGLc 2, METAc 3, MSFTc 4, NVDAc 5, TSLAc 6, SPCXc 8), spender = the mainnet guard address (not deployed yet; the region page and this line show it once it is), and amount `0`. The allowance becomes 0 and every protect refuses. The rule stays on in the guard, so a status must read the allowance too. Do not use `setUserPositionManager(Taker, false)` for this: other apps that use the Taker for the loan stop working too. Fork-tested on a stand-in token ([contracts/test/TutelaGuardRefusals.t.sol](contracts/test/TutelaGuardRefusals.t.sol), `test_guardOffWithNoSite_takerApproveWithdrawZero_protectIsRefused`); confirmed on Base mainnet data with the real NVDAc token by a read-only simulation (FORK_FACTS.md, Before the mainnet deploy).
- Anyone can call setup on the contract directly. The country check is on the page only, so the keeper may act for a wallet the page would block. The contract is open to anyone.
- The country check does not stop a VPN.
- The keeper has one protect in flight at a time, for all borrowers together (one keeper account, one nonce at a time). With several loans under their trigger it protects the one with the lowest health factor first; the others wait for the next block. A protect with no receipt after about 100 blocks (about 20 s on Base) is replaced at the same nonce with a higher fee, or cancelled if the loan recovered; it is never sent a second time beside the first.

Keeper settings are environment values (names only here): `TUTELA_KEEPER_RPC_URL` (required), `KEEPER_KEY_FILE` (required, a file with mode 0400), `TUTELA_KEEPER_BACKUP_RPC_URL`, `TUTELA_KEEPER_HEARTBEAT_URL`, `TUTELA_KEEPER_ALERT_URL`, `TUTELA_KEEPER_LOW_GAS_WEI`, `TUTELA_KEEPER_WAIT_BLOCKS` (blocks without a receipt before a replace or cancel, default 100), `TUTELA_KEEPER_POLL_SECONDS` (how often it looks for a block, default 1), `TUTELA_LOG_RPC_URL` (a comma-separated list of nodes for log reads only, tried in order), `TUTELA_LOG_RANGE` (blocks per log query, 1 to 100000, default 10000), `TUTELA_KEEPER_MAX_COST_WEI` (cost cap of one transaction, gas x fee cap, default 3e14 wei), `TUTELA_KEEPER_CALL_TIMEOUT_SECONDS` (deadline of each chain call, default 20). See `docs/keeper-deploy-note.md`.

## Who can use the site

The site is closed to visitors in the United States and its territories, in OFAC-sanctioned countries and regions, and when the host cannot tell where the visitor is. Only the region page and the Terms page stay open. The block covers the site, not the chain: the contracts stay open to anyone. See [docs/adr/](docs/adr/).

The IP block is best effort. Some traffic from occupied areas may appear as coming from RU, and a VPN gets around it. It is not a wallet sanctions screen.

The country header is trusted only when `VERCEL=1`. Setting `VERCEL=1` off Vercel makes the server trust the header, so use it on developer machines only.

The Terms page states the highest band, fee and tip the guard can ever use. It reads them from [docs/guard-limits.json](docs/guard-limits.json), the one place these numbers are kept.

## Takeover Book and buyer pool (next)

The Takeover Book and the buyer pool are a next step. They are in design only: nothing is built, nothing runs, and this release claims no result from them. No part of the guard depends on them.

<!-- TODO (builder): one or two lines that say what the Takeover Book does, in words the builder approves. -->

## Not in this release

- Wallet address sanctions screening.
- The Takeover Book and buyer pool above.
- A mainnet protect and its receipt (not yet).
- The demo video.
- Valuing a paused stock at 0 in sizing.
