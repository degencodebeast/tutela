# Tutela

A guard for USDC loans against tokenized stocks on Aave V4 on Base.

When a loan falls under its trigger, anyone can call protect. The guard repays part of the loan with a flash loan, sells a capped slice of one chosen stock above a price floor, and puts the unsold stock back into the loan. The borrower does not need to be online.

On Aave V4's stock market on Base, no loan automation we found works from a plain wallet: the main tool we found needs its own smart wallet there. Tutela works from a plain wallet. The borrower signs once, through Aave, and can switch the guard off with one wallet call.

<!-- TODO (mainnet): add the two liquidation counts to the line above after a fresh recount. -->

**Status.** The guard contract is deployed on Base mainnet at `0x4542E059B49391e515977D17F1E1E17bEcF8E493`, and its source is verified on Basescan. The deployed code passed the check against the build and all 28 constructor values passed. No loan is set up on it, no protect has run and the keeper does not run on mainnet. Each row that needs one of those says "filled at mainnet deploy". Terms: [GLOSSARY.md](GLOSSARY.md). Decisions: [docs/adr/](docs/adr/). Source: [github.com/degencodebeast/tutela](https://github.com/degencodebeast/tutela).

## Verify in 2 minutes

Three checks that need no setup. The first runs on the page. The second is filled. The third stays empty until the first mainnet protect. The full table is under [Verify it yourself](#verify-it-yourself).

| Check | What to open | What you should see | About how long |
| --- | --- | --- | --- |
| Replay the recorded drill | Open the /judge page. Go to "Replay the drill". Click "Next step" four times. | Five steps, each with a block, a health factor and an oracle price. The label says "recorded on a Base mainnet fork at block 62,300,000". Step 5 shows the receipt: the amount repaid, the fee, and the health factor before and after. | about 1 minute |
| Verified guard source | [Guard 0x4542E059B49391e515977D17F1E1E17bEcF8E493 on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) | The Basescan page for the guard shows its source code as verified. | about 1 minute |
| Mainnet protect receipt (builder test) | filled at mainnet deploy | After the first mainnet protect: a successful Basescan transaction. Its label says "builder test", and it is never counted as user traction. | about 30 seconds |

## Contents

1. [Verify it yourself](#verify-it-yourself)
2. [Judge bar: criteria to evidence](#judge-bar-criteria-to-evidence)
3. [Run it on a copy of Base](#run-it-on-a-copy-of-base)
4. [What the guard enforces, and what Aave enforces](#what-the-guard-enforces-and-what-aave-enforces)
5. [Owner powers](#owner-powers)
6. [Measured numbers](#measured-numbers)
7. [Replay of past liquidations](#replay-of-past-liquidations)
8. [Stated limits](#stated-limits)
9. [Who can use the site](#who-can-use-the-site)
10. [Takeover Book and buyer pool (next)](#takeover-book-and-buyer-pool-next)
11. [Not in this release](#not-in-this-release)

## Verify it yourself

Every row is either a command you can run or a link. Rows that need a later mainnet step are empty until it happens.

| What | Where or command | Result |
| --- | --- | --- |
| Guard address and verified source | `0x4542E059B49391e515977D17F1E1E17bEcF8E493` on Base mainnet | [Source verified on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |
| Deployed commit | `git diff --stat e127037 HEAD -- contracts foundry.toml lib` prints nothing | The deployed contracts are those of commit `e127037`. Nothing in `contracts/`, `foundry.toml` or `lib/` has changed since. |
| Bytecode hash of the build | `forge build && forge inspect TutelaGuard deployedBytecode \| cast keccak` (no fork needed; this is the hash of the build with empty immutable slots) | deployed code, immutables masked, from a build in the checkout that deployed: `0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8`. Do not expect this hash from your own clone: a clone in another folder gets a different metadata tail and so a different full hash (for example `0x73d47541a2d0d73d50b4407b071cbe7e5da073a299ccb4bef67f3ff08e262077`). To compare from any clone, strip the metadata tail and keep the immutable mask: `GUARD_STRIP_METADATA=1`, see [docs/deploy-mainnet.md](docs/deploy-mainnet.md), step 4 |
| Check of the deployed code against the build | `FORK_PORT=<port> ./scripts/check-deployed-code.sh` after `./scripts/deploy-fork.sh` (fork). A plain hash of the deployed code never matches the build, because the guard has 6 immutable values (52 byte ranges) that the constructor writes into the code. The script sets those ranges to zero in the deployed code, then compares; on the fork both hash to `0x73d47541a2d0d73d50b4407b071cbe7e5da073a299ccb4bef67f3ff08e262077` ([FORK_FACTS.md](FORK_FACTS.md), "Deploy and walking path"). It does not check the constructor values themselves: those are read through the guard's getters (`spoke`, `giver`, `taker`, `morpho`, `usdc`, `feeRecipient`) at the mainnet deploy. | mainnet check: `GUARD_RPC_URL=<Base node> scripts/check-guard.sh <guard> <intended file>` against the guard, built from the checkout that deployed: PASS, `ok code equals the build (immutables masked)` and all 28 values ok (deploy block 68,584,132). It reads Base, so it needs a node address. `check-deployed-code.sh` makes no mainnet RPC call: it runs on a local fork |
| Seam 1: contracts, on the fork | `forge test -j 1` (fork: needs `./scripts/start-fork.sh` and `./scripts/deploy-fork.sh` first; `./scripts/test.sh` runs seams 1 and 2) | run it: `./scripts/test.sh` |
| Seam 2: server and keeper, on the fork | `forge build && cd backend && go vet ./... && go test -count=1 -p 1 -timeout 35m ./...` (a fork test of the server and keeper; same start as seam 1; `forge build` first, because the keeper scenarios etch the test contracts EtchedFeed and PoolMover that `deploy-fork.sh` does not build; the keeper package takes about 17 minutes) | run it: `./scripts/test.sh` |
| Seam 3: the page, on the fork | `scripts/page-path.sh` (fork: start and deploy first) | run it: `./scripts/page-path.sh` |
| Every measured fact and its test | [FORK_FACTS.md](FORK_FACTS.md), one command per row | see the file |
| Owner powers | [Owner powers](#owner-powers) | read from [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol) |
| Mainnet receipts | [Mainnet transactions](#mainnet-transactions) | filled at mainnet deploy |

Most tests need the fork, because they read Aave, the pools and the price feeds at one pinned block. A fork test marked "(Stand-in)" in [FORK_FACTS.md](FORK_FACTS.md) uses a plain token at the stock address, because Anvil cannot run the real stock token. Those facts are not proved on mainnet until the first mainnet protect.

## Judge bar: criteria to evidence

The Official Rules (section 7) say a panel scores "the criteria included on the Quest Page", weighted equally unless the page sets weights. The Quest Page lists no criteria. The only published statement is in the sponsor's launch thread of 2026-11-05 ([thread](https://x.com/base/status/2118282380683206951)): "How projects will be judged: 50% Traction: real usage, verified onchain. 25% Product: utility, creativity, execution. 25% Build in public: dated progress posts and community growth." The rules point to criteria the page does not list, so we treat 50/25/25 as the sponsor's stated intent, not a confirmed rule. Rules rechecked before submission.

| Criterion | Evidence | Link |
| --- | --- | --- |
| Traction: real usage, verified onchain | Real protect count, with builder tests labelled and never counted | filled at mainnet deploy |
| Product: utility, creativity, execution | The guard acts while the borrower is offline; every limit is stated below; every number has a test | [FORK_FACTS.md](FORK_FACTS.md), [contracts/test/](contracts/test/) |
| Product: the page | Health page, borrow screen and loan page, each labelled when it shows fork data | [web/app/](web/app/) |
| Build in public: dated progress posts | filled after the posts go out | filled after the posts go out |

### Mainnet transactions

Every protect made by the builder or the Tutela team is labelled "builder test" and is never counted as user traction.

| Transaction hash | What it shows | Builder Code suffix present |
| --- | --- | --- |
| [0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949](https://basescan.org/tx/0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949) | guard deploy, Base block 68,584,132, status 1 | no: a contract creation carries no suffix |
| filled at mainnet deploy | setup of a loan (builder test) | filled at mainnet deploy |
| filled at mainnet deploy | first protect, with its receipt (builder test) | filled at mainnet deploy |
| filled at mainnet deploy | revoke | filled at mainnet deploy |

Real protect count after mainnet: filled at mainnet deploy. It is stated even if it is 1.

### Source verification

| Where | Link |
| --- | --- |
| Basescan | [Guard 0x4542E059B49391e515977D17F1E1E17bEcF8E493](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |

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

## Measured numbers

Market replay numbers. Label: **market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured.**

| Number | Value | Source |
| --- | --- | --- |
| Worst reopen fall after a weekend, all 8 stocks | -2.62% (NVDA, 2026-11-09) | [backend/internal/gap/embedded_test.go](backend/internal/gap/embedded_test.go), line 27; data in [backend/internal/gap/gap-history.json](backend/internal/gap/gap-history.json) |
| Worst 5-minute fall of an Aave stock feed, Sep 1 to Dec 1 | -8.09% (GOOGLc, 2026-10-28) | [FORK_FACTS.md](FORK_FACTS.md), TWAP window replay, line 106 |
| Highest pool fee on a replay path | 4.00% (AMZNc); 1.89% (GOOGLc) | [FORK_FACTS.md](FORK_FACTS.md), lines 106 and 107 |
| Pool wait after a jump at a 60 s window | 109 s (AMZNc), 52 s (GOOGLc), 4 s (AAPLc, NVDAc), 0 s (MSFTc, METAc) | [FORK_FACTS.md](FORK_FACTS.md), lines 123 to 125; test `TwapReplay.t.sol` |

Fork measurements. Label: **measured on a fork at block 62,300,000**, with a plain stand-in token at the stock address.

| Number | Value | Source |
| --- | --- | --- |
| Slice cap per stock (Stand-in) | 113,726 (METAc) to 243,079 (AAPLc) USDC | [FORK_FACTS.md](FORK_FACTS.md), "baseBand and slice cap per stock"; set in [contracts/script/DeployFork.s.sol](contracts/script/DeployFork.s.sol), lines 66 to 73 |
| Slice cap per stock at mainnet deploy (Stand-in) | 84,000 (TSLAc) to 449,000 (AMZNc) USDC: 80% of the largest slice that filled with each pool at the oracle price, rounded down to 1,000 USDC, measured on forks at blocks 68,199,564 and 68,535,732 (2026-12-09, 2026-12-10); a cap is an upper bound, and one is not lowered while it sends at least as much as the lower cap in a fall | [FORK_FACTS.md](FORK_FACTS.md), "Deploy caps"; set in [contracts/script/DeployMainnet.s.sol](contracts/script/DeployMainnet.s.sol); test `contracts/test/pools/DeployCaps.t.sol` |
| Protect size in a falling market (Stand-in) | About 6,700 (MSFTc) to 124,000 (NVDAc) USDC per protect, measured on a fork at block 68,216,808 (2026-12-09) with each pool pushed 1% under the oracle price. The deployed cap does not fill then; the keeper's size search (half, a quarter, ... of the cap, then 75%) finds these, at a sale cost of 1.47% to 2.19%. The search is coarse today: it can send less than would fill. The keeper repeats protects, so a large loan needs more of them | [FORK_FACTS.md](FORK_FACTS.md), "Deploy caps"; set in [contracts/script/DeployMainnet.s.sol](contracts/script/DeployMainnet.s.sol); test `contracts/test/pools/DeployCaps.t.sol` |
| Gas of a minimum-size protect | 1,311,610 execution gas (Stand-in); the 0.10 USDC tip is 8.9 times its cost at the pinned block | [FORK_FACTS.md](FORK_FACTS.md), "Tip X% and the gas of the real protect"; test `TutelaGuardTipGas.t.sol` |

Pool caps come from one block. Pool liquidity moves.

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
- When the guard says "cannot act" for a loan under 1.0, the page names the limit that binds (the caller's amount, the volume budget left in the window, the slice cap, the allowance or the guarded stock supplied), so you know what to raise.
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
- If another collateral stock of the loan is paused by Aave or its price feed is stale, Tutela refuses to act and shows why. A stranger can add a tiny amount to an empty stock of your loan to make this happen during an Aave pause. Turning off an unused stock as collateral prevents this: after a stranger supplies 1 unit, the collateral flag stays off and a pause of that stock does not stop protect. Fork-tested on a stand-in token ([contracts/test/TutelaGuardRefusals.t.sol](contracts/test/TutelaGuardRefusals.t.sol), `test_flagTurnedOff_*`); confirmed on mainnet: filled at mainnet deploy. Valuing a paused stock at 0 in sizing is a post-hackathon fix.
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
- The keeper running on mainnet (filled at mainnet deploy).
- The guard on mainnet, its verified source and the mainnet receipts above.
- Setup estimate and receipts on the loan page.
- The end-to-end rehearsal record, the demo video and the judge page.
- Valuing a paused stock at 0 in sizing.
