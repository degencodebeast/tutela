# Deploy the guard to Base mainnet

Only the builder runs the steps that send a transaction (step 3), with their own signer. No key, mnemonic or keystore is
read by any file in this repository, and no node address is written in one. Every value in angle brackets is filled in
by the builder at run time.

## 1. Caps at the deploy block

Pool liquidity moves, so each stock's slice cap is measured again just before the deploy (FORK_FACTS.md, Before the
mainnet deploy, Deploy caps):

```bash
FORK_PORT=<port> FORK_LATEST=1 ./scripts/start-fork.sh        # a local copy of Base at the latest block
# In a local copy of config/tutela.json only (never committed): set fork.blockNumber to the block it printed.
FORK_PORT=<port> forge test -j 1 --match-path contracts/test/pools/DeployCaps.t.sol --match-test test_deployCap_ -vv
```

Each stock logs the largest repay that fills at the oracle price (the measured cap). The deployed cap is 80% of it,
rounded down to 1,000 USDC. Write the deployed caps into the `CAP_*` constants of `contracts/script/DeployMainnet.s.sol`
and both columns into the Deploy caps table of FORK_FACTS.md (with the block and date). Then, on the same fork: the
keeper's size path must land a protect on each stock with the pool pushed 1% under the oracle price, and the fee case
logs the highest pool fee at which each deployed cap still fills.

```bash
FORK_PORT=<port> forge test -j 1 --match-path contracts/test/pools/DeployCaps.t.sol --match-test 'test_keeperCutPath_|test_deployedCapFee_' -vv
FORK_PORT=<port> ./scripts/stop-fork.sh
scripts/deploy-mainnet.test.sh                                   # the constants equal the table
scripts/keeper-mirror.test.sh                                    # the cut-path test still matches the keeper
forge test --match-path contracts/test/DeployMainnet.t.sol
```

## 1b. The real token through the final build

Run before signing, on the final build. Read only (`eth_simulateV1`; nothing is sent or signed), on the exact commit to deploy:

```bash
forge build
GUARD_RPC_URL=<Base node> scripts/check-real-token.sh <borrower 1> <borrower 2>
```

Two plain wallets (no code) with NVDAc collateral and at least 5 USDC of debt. Pass: `PASS` for each and exit 0. The
script deploys the build inside the simulation, protects 5 USDC with the real NVDAc, checks the guard is left empty and
that transfer policy 5 authorizes it, then makes the no-site guard-off call and checks protect is refused.

## 1c. The keeper still finds a slice, at the deploy block

Run before signing, right after 1b. The caps are not measured again here: they are reviewed constants, and the owner
can only lower a cap, so a cap set at a thin moment would be lost for good. This step checks that the keeper's size
path still lands a protect on the two stocks whose caps the pool's USDC side sets, with each pool pushed 1% under the
oracle price, on a local copy of Base at the latest block (a few minutes; nothing is sent to Base):

```bash
FORK_PORT=<port> scripts/check-cut-path.sh            # MSFTc and TSLAc; name other stocks to check them too
```

Pass: `PASS` for each stock and exit 0. On `FAIL`: stop and report. Do not change the caps.

## 2. Dry run on a local copy of Base

The same script, without `--broadcast`, against a local copy at the latest block. The fee recipient is fixed in the
script: the builder's wallet 0xEc65A0d179538B1BB534a977293a02fB990cfE29 (`FEE_RECIPIENT`). It refuses a zero address, a
placeholder value, a fee recipient that is also the owner, the deployer (`--sender`) or the keeper's gas wallet
(`KEEPER`, equal to `keeper.address` in config/tutela.mainnet.json), an owner that is the keeper's gas wallet, a chain
other than Base and a pool the factory does not name; then it simulates the deploy and prints every constructor value,
every value the guard will hold, and one `intended:` line.

The simulation needs gas money at `--sender` on the local copy. If the deployer address holds no ETH there, the dry run
stops with a lack of funds before it prints the values. Give it test ETH on the local copy only (this changes nothing on
Base):

```bash
cast rpc --rpc-url http://127.0.0.1:<port> anvil_setBalance <deployer address> 0x8AC7230489E80000   # 10 ETH, local copy only
```

```bash
FORK_PORT=<port> FORK_LATEST=1 ./scripts/start-fork.sh
cast rpc --rpc-url http://127.0.0.1:<port> anvil_setBalance <deployer address> 0x8AC7230489E80000
TUTELA_OWNER=<owner address> \
  forge script contracts/script/DeployMainnet.s.sol:DeployMainnet --rpc-url http://127.0.0.1:<port> \
  --sender <deployer address> | tee logs/deploy-mainnet-dry-run.log
sed -n 's/^ *intended: //p' logs/deploy-mainnet-dry-run.log > logs/guard-intended-mainnet.json
FORK_PORT=<port> ./scripts/stop-fork.sh
```

Read every printed value before step 3: `constructor: feeRecipient` and `guard: feeRecipient` must both be
0xEc65A0d179538B1BB534a977293a02fB990cfE29, so the `intended:` line that step 4 compares against carries it. The fee
recipient and the owner are the builder's own addresses, never the keeper's; the script refuses the keeper's gas wallet
as fee recipient and as owner.

## 3. Deploy (the builder, with their yes)

```bash
TUTELA_OWNER=<owner address> \
  forge script contracts/script/DeployMainnet.s.sol:DeployMainnet --rpc-url <Base node> \
  --broadcast <signer flags, for example --ledger or --account <name>> --sender <deployer address> \
  --verify <verifier flags>
```

The script runs the same checks first and prints the same `intended:` line, which must equal the dry run's.

## 4. Check the deployed guard (right after step 3)

```bash
forge build
GUARD_RPC_URL=<Base node> scripts/check-guard.sh <guard address> logs/guard-intended-mainnet.json
```

Run the check against a build made from the checkout that deployed. A build in another folder gives another IPFS metadata hash in the tail of the code (32 bytes near the end of the code), so its masked hash differs from the deployed one even when every executable byte is equal; on 2026-12-10 a worktree build gave 0x73d47541...2077 against the deployed 0x2a5b1882...b4d8, and the only differing bytes were 22080 to 22111 of 22,123. Fallback for a build from another folder: set `GUARD_STRIP_METADATA=1`. The script then cuts the CBOR metadata tail from both codes after the immutable mask and compares the keccak of the rest, and still reads every value through its getter. The tail length is the last 2 bytes of the runtime code plus those 2 bytes: for the deployed guard they are `0x0033`, so 51 + 2 = 53 bytes, starting at byte 22070 of 22,123.

```bash
GUARD_STRIP_METADATA=1 GUARD_RPC_URL=<Base node> scripts/check-guard.sh <guard address> logs/guard-intended-mainnet.json
```

Pass: `ok    executable code equals the build (immutables masked, metadata tail stripped)`, 28 more `ok` lines, exit 0. This is the fallback, not the pass; the pass is the run from the checkout that deployed.

Pass: `ok    code equals the build`, an `ok` line for each of the 28 values (spoke, giver, taker, morpho, usdc,
feeRecipient, owner, pendingOwner = 0, the pool and slice cap of each of the 9 reserve ids, feeBps, minTip), and exit 0.
Any `WRONG` line or a non-zero exit: stop; do not set up any loan on that guard. The code hash it prints must equal the
masked hash of the build from the checkout that deployed, recorded in FORK_FACTS.md (Deploy and walking path).

## 5. After the check

- Basescan shows the verified source of the guard address.
- Only then: the mainnet deployment file (`config/deployments/mainnet.json`, named by `deployment` and `guardAbi` in
  `config/tutela.mainnet.json`; the web app imports it by that name) and the guard address in README and the GitBook
  pages (one change, with its test). The guard-off call's spender needs no edit: the page takes it from the guard the
  server reads from this file. Both Docker contexts list the file, and the server's lists the guard ABI too.
- Done on 2026-12-10 for the guard at the address in the deployment file (deploy block 68,584,132).

## 6. Keeper low-gas limit (the builder, in the keeper hosting step)

The keeper alerts when its gas wallet holds less than a limit. The limit is the environment value
`TUTELA_KEEPER_LOW_GAS_WEI` (a whole number of wei) on the keeper's host; no code change. The builder sets it when they
set up the keeper's hosting.

- Start: 0.0003 ETH, `TUTELA_KEEPER_LOW_GAS_WEI=300000000000000`.
- Raise it to 0.002 ETH, `TUTELA_KEEPER_LOW_GAS_WEI=2000000000000000`, once the wallet holds $10 or more, and before
  any public launch.

Cost per protect, measured 2026-12-09: ETH/USD 1,485.00 (the Chainlink feed on Base), base fee 0.005 gwei.

| Protect | Gas per transaction | Cost | Protects per $1 | Cost at a 20x fee spike |
|---|---|---|---|---|
| Minimum protect (5 USDC) | 1,333,346 | about $0.0099 | about 101 | $0.198 |
| MSFTc at its slice cap | about 3,183,648 | about $0.0236 | about 42 | $0.47 |

The L1 data fee in these costs is an estimate, from the measure at the pinned block. Measure again before a change of
the limit.
