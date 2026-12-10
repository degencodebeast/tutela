# Technical checks

The Verify page on the site (`/judge`) is short and plain. This document keeps everything a judge can run or open to check Tutela: commands, hashes, test seams, measured numbers and mainnet transactions. Each row is a command you can run or a link. A row that needs a later mainnet step says "not yet" until it happens.

Source facts: the guard address and its deploy block are in `config/deployments/mainnet.json`. The recorded test run is `docs/drill/drill.json`. The other numbers come from the files named in each row. The project overview is in [README.md](../README.md).

## Verify in 2 minutes

Three checks that need no setup. The first runs on the Verify page (/judge). The second is filled. The third says "not yet" until the first mainnet protect. The full table is under [Verify it yourself](#verify-it-yourself).

| Check | What to open | What you should see | About how long |
| --- | --- | --- | --- |
| Replay the recorded test run | Open the Verify page (/judge). Under "Replay the test run", press "Replay the test run", then press "Next step" four times. | Five steps, each with a block, a health factor and an oracle price. The label says "recorded on a copy of Base (not real money) at block 62,300,000". Step 5 shows the receipt: the amount repaid, the fee, and the health factor before and after. | about 1 minute |
| Verified guard source | [Guard 0x4542E059B49391e515977D17F1E1E17bEcF8E493 on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) | The Basescan page for the guard shows its source code as verified. | about 1 minute |
| Mainnet protect receipt (builder test) | not yet | After the first mainnet protect: a successful Basescan transaction. Its label says "builder test". These rows are the builder's own test, not users. | about 30 seconds |

## Verify it yourself

Every row is either a command you can run or a link. Rows that need a later mainnet step say "not yet" until it happens.

| What | Where or command | Result |
| --- | --- | --- |
| Guard address and verified source | `0x4542E059B49391e515977D17F1E1E17bEcF8E493` on Base mainnet | [Source verified on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |
| Deployed commit | `git diff --stat e127037 HEAD -- contracts foundry.toml lib` prints nothing | The deployed contracts are those of commit `e127037`. Nothing in `contracts/`, `foundry.toml` or `lib/` has changed since. |
| Bytecode hash of the build | `forge build && forge inspect TutelaGuard deployedBytecode \| cast keccak` (no fork needed; this is the hash of the build with empty immutable slots) | deployed code, immutables masked, from a build in the checkout that deployed: `0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8`. Do not expect this hash from your own clone: a clone in another folder gets a different metadata tail and so a different full hash (for example `0x73d47541a2d0d73d50b4407b071cbe7e5da073a299ccb4bef67f3ff08e262077`). To compare from any clone, strip the metadata tail and keep the immutable mask: `GUARD_STRIP_METADATA=1`, see [docs/deploy-mainnet.md](../docs/deploy-mainnet.md), step 4 |
| Check of the deployed code against the build | `FORK_PORT=<port> ./scripts/check-deployed-code.sh` after `./scripts/deploy-fork.sh` (fork). A plain hash of the deployed code never matches the build, because the guard has 6 immutable values (52 byte ranges) that the constructor writes into the code. The script sets those ranges to zero in the deployed code, then compares; on the fork both hash to `0x73d47541a2d0d73d50b4407b071cbe7e5da073a299ccb4bef67f3ff08e262077` ([FORK_FACTS.md](../FORK_FACTS.md), "Deploy and walking path"). It does not check the constructor values themselves: those are read through the guard's getters (`spoke`, `giver`, `taker`, `morpho`, `usdc`, `feeRecipient`) at the mainnet deploy. | mainnet check: `GUARD_RPC_URL=<Base node> scripts/check-guard.sh <guard> <intended file>` against the guard, built from the checkout that deployed: PASS, `ok code equals the build (immutables masked)` and all 28 values ok (deploy block 68,584,132). It reads Base, so it needs a node address. `check-deployed-code.sh` makes no mainnet RPC call: it runs on a local fork |
| Seam 1: contracts, on the fork | `forge test -j 1` (fork: needs `./scripts/start-fork.sh` and `./scripts/deploy-fork.sh` first; `./scripts/test.sh` runs seams 1 and 2) | run it: `./scripts/test.sh` |
| Seam 2: server and keeper, on the fork | `forge build && cd backend && go vet ./... && go test -count=1 -p 1 -timeout 35m ./...` (a fork test of the server and keeper; same start as seam 1; `forge build` first, because the keeper scenarios etch the test contracts EtchedFeed and PoolMover that `deploy-fork.sh` does not build; the keeper package takes about 17 minutes) | run it: `./scripts/test.sh` |
| Seam 3: the page, on the fork | `scripts/page-path.sh` (fork: start and deploy first) | run it: `./scripts/page-path.sh` |
| Every measured fact and its test | [FORK_FACTS.md](../FORK_FACTS.md), one command per row | see the file |
| Owner powers | [Owner powers](../README.md#owner-powers) | read from [contracts/src/TutelaGuard.sol](../contracts/src/TutelaGuard.sol) |
| Mainnet receipts | [Mainnet transactions](#mainnet-transactions) | not yet |

Most tests need the fork, because they read Aave, the pools and the price feeds at one pinned block. A fork test marked "(Stand-in)" in [FORK_FACTS.md](../FORK_FACTS.md) uses a plain token at the stock address, because Anvil cannot run the real stock token. Those facts are not proved on mainnet until the first mainnet protect.

## The same price fall, with and without the guard

One recorded run, one loan, two price falls of 15%. Label: **Replay on a copy of Base**, block 62,300,000, recorded 2026-12-09. The Verify page shows the same two numbers.

| Case | Health factor after the second fall | Result |
| --- | --- | --- |
| Without the guard | 0.93 | Liquidated |
| With the guard | 1.06 | Not liquidated |

The guard cannot save every loan: a fast fall can still win, and the risk list says when.

The values come from the recorded run named in `docs/demo/runs.json`, the one the demo narration uses. A test compares this table with that file.

## Why the guard runs on any market day

Tutela acts while you are not watching, on any market day. All 47 Base liquidations from 2026-09-25 to 2026-11-20 fell on weekdays. None fell on a Saturday or a Sunday.

## Measured numbers

Market replay numbers. Label: **market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured.**

| Number | Value | Source |
| --- | --- | --- |
| Worst reopen fall after a weekend, all 8 stocks | -2.62% (NVDA, 2026-11-09) | [backend/internal/gap/embedded_test.go](../backend/internal/gap/embedded_test.go), line 27; data in [backend/internal/gap/gap-history.json](../backend/internal/gap/gap-history.json) |
| Worst 5-minute fall of an Aave stock feed, Sep 1 to Dec 1 | -8.09% (GOOGLc, 2026-10-28) | [FORK_FACTS.md](../FORK_FACTS.md), TWAP window replay, line 106 |
| Highest pool fee on a replay path | 4.00% (AMZNc); 1.89% (GOOGLc) | [FORK_FACTS.md](../FORK_FACTS.md), lines 106 and 107 |
| Pool wait after a jump at a 60 s window | 109 s in total, longest single wait 105 s (AMZNc), 52 s (GOOGLc), 4 s (AAPLc, NVDAc), 0 s (MSFTc, METAc) | [FORK_FACTS.md](../FORK_FACTS.md), lines 123 to 125; test `TwapReplay.t.sol` |

Fork measurements. Label: **measured on a fork at block 62,300,000**, with a plain stand-in token at the stock address.

| Number | Value | Source |
| --- | --- | --- |
| Slice cap per stock (Stand-in) | 113,726 (METAc) to 243,079 (AAPLc) USDC | [FORK_FACTS.md](../FORK_FACTS.md), "baseBand and slice cap per stock"; set in [contracts/script/DeployFork.s.sol](../contracts/script/DeployFork.s.sol), lines 66 to 73 |
| Slice cap per stock at mainnet deploy (Stand-in) | 84,000 (TSLAc) to 449,000 (AMZNc) USDC: 80% of the largest slice that filled with each pool at the oracle price, rounded down to 1,000 USDC, measured on forks at blocks 68,199,564 and 68,535,732 (2026-12-09, 2026-12-10); a cap is an upper bound, and one is not lowered while it sends at least as much as the lower cap in a fall | [FORK_FACTS.md](../FORK_FACTS.md), "Deploy caps"; set in [contracts/script/DeployMainnet.s.sol](../contracts/script/DeployMainnet.s.sol); test `contracts/test/pools/DeployCaps.t.sol` |
| Protect size in a falling market (Stand-in) | About 6,700 (MSFTc) to 124,000 (NVDAc) USDC per protect, measured on a fork at block 68,216,808 (2026-12-09) with each pool pushed 1% under the oracle price. The deployed cap does not fill then; the keeper's size search (half, a quarter, ... of the cap, then 75%) finds these, at a sale cost of 1.47% to 2.19%. The search is coarse today: it can send less than would fill. The keeper repeats protects, so a large loan needs more of them | [FORK_FACTS.md](../FORK_FACTS.md), "Deploy caps"; set in [contracts/script/DeployMainnet.s.sol](../contracts/script/DeployMainnet.s.sol); test `contracts/test/pools/DeployCaps.t.sol` |
| Gas of a minimum-size protect | 1,311,610 execution gas (Stand-in); the 0.10 USDC tip is 8.9 times its cost at the pinned block | [FORK_FACTS.md](../FORK_FACTS.md), "Tip X% and the gas of the real protect"; test `TutelaGuardTipGas.t.sol` |

Pool caps come from one block. Pool liquidity moves.

## Mainnet transactions

Every protect run by the builder or the Tutela team is labelled "builder test". It is the builder's own test, not a user.

| Transaction hash | What it shows | Builder Code suffix present |
| --- | --- | --- |
| [0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949](https://basescan.org/tx/0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949) | guard deploy, Base block 68,584,132, status 1 | no: a contract creation carries no suffix |
| not yet | setup of a loan (builder test) | not yet |
| not yet | first protect, with its receipt (builder test) | not yet |
| not yet | revoke | not yet |

Real protect count after launch: not yet. It is stated even if it is 1.
