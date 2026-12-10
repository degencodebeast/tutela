# Verify it yourself

Every row is a command you can run or a link you can open. Rows that need a later mainnet step are empty until it happens.

Source: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Verify in 2 minutes" and "Verify it yourself"; [docs/judge/judge.json](https://github.com/degencodebeast/tutela/blob/main/docs/judge/judge.json).

## Three checks that need no setup

| Check | What to open | What you should see | About how long |
| --- | --- | --- | --- |
| Replay the recorded drill | Open the /judge page. Go to "Replay the drill". Click "Next step" four times. | Five steps, each with a block, a health factor and an oracle price. The label says "recorded on a Base mainnet fork at block 62,300,000". Step 5 shows the receipt: the amount repaid, the fee, and the health factor before and after. | about 1 minute |
| Verified guard source | [Guard 0x4542E059B49391e515977D17F1E1E17bEcF8E493 on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) | The Basescan page for the guard shows its source code as verified. | about 1 minute |
| Mainnet protect receipt (builder test) | filled at mainnet deploy | After the first mainnet protect: a successful Basescan transaction. Its label says "builder test", and it is never counted as user traction. | about 30 seconds |

## Commands

| What | Command | Result |
| --- | --- | --- |
| Guard address and verified source | `0x4542E059B49391e515977D17F1E1E17bEcF8E493` on Base mainnet | [Source verified on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |
| Bytecode hash of the build | `forge build && forge inspect TutelaGuard deployedBytecode \| cast keccak` | deployed code, immutables masked, from a build in the checkout that deployed: `0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8`. Do not expect this hash from your own clone: a clone in another folder gets a different metadata tail and so a different full hash (for example `0x73d47541a2d0d73d50b4407b071cbe7e5da073a299ccb4bef67f3ff08e262077`). To compare from any clone, strip the metadata tail and keep the immutable mask (`GUARD_STRIP_METADATA=1`, step 4 of docs/deploy-mainnet.md in the repository) |
| Check of the deployed code against the build | `FORK_PORT=<port> ./scripts/check-deployed-code.sh` after `./scripts/deploy-fork.sh` | mainnet check: `GUARD_RPC_URL=<Base node> scripts/check-guard.sh <guard> <intended file>` against the guard, built from the checkout that deployed: PASS, `ok code equals the build (immutables masked)` and all 28 values ok (deploy block 68,584,132). It reads Base, so it needs a node address |
| Seams 1 and 2: contracts, server and keeper, on the fork | `./scripts/test.sh` (start the fork and deploy first) | run it |
| Seam 3: the page, on the fork | `./scripts/page-path.sh` | run it |
| Every measured fact and its test | [FORK_FACTS.md](https://github.com/degencodebeast/tutela/blob/main/FORK_FACTS.md), one command per row | see the file |

A plain hash of the deployed code never matches the build, because the guard has immutable values that the constructor writes into the code. The script sets those ranges to zero, then compares. It does not check the constructor values themselves: those are read through the guard's getters at the mainnet deploy.

Most tests need a local copy of Base at the pinned block 62,300,000, set in [config/tutela.json](https://github.com/degencodebeast/tutela/blob/main/config/tutela.json). A fork test marked "(Stand-in)" in FORK_FACTS.md uses a plain token at the stock address. Those facts are not proved on mainnet until the first mainnet protect.

## Mainnet transactions

Every protect made by the builder or the Tutela team is labelled "builder test" and is never counted as user traction. Real protect count after mainnet: filled at mainnet deploy.

| What it shows | Transaction hash |
| --- | --- |
| Guard deploy | [0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949](https://basescan.org/tx/0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949) |
| Setup of a loan (builder test) | filled at mainnet deploy |
| First protect, with its receipt (builder test) | filled at mainnet deploy |
| Revoke | filled at mainnet deploy |
