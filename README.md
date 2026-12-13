# Tutela

**Tutela is a circuit breaker that lowers liquidation risk on USDC loans against tokenized US stocks on Aave V4 on Base. Below your trigger, it repays part of the loan from your own stock, before a liquidator takes about 5%.**

- **47** stock-loan liquidations on Aave V4 on Base, 2026-09-25 to 2026-11-20. In **27** of them, the wallet held under $1 of USDC.
- **31 of 47:** in our replay, Tutela could have stepped in at a median cost of about 1% of debt instead of about 5%. In 16 it could not.
- **4** rescues on Base mainnet on our own test loan, from a verified contract, live since 2026-12-10.

[Demo video (3:18)](https://vimeo.com/1254860861) · [Live site](https://usetutela.xyz) · [Verify page](https://usetutela.xyz/judge) · [Check any loan](https://usetutela.xyz/health) · [Docs](https://tutela-docs.gitbook.io/tutela)

[![A live rescue on Base: health factor 1.30 below the 1.35 trigger, then No debt 5 seconds later. Click to watch the demo video.](docs/img/rescue-before-after.png)](https://vimeo.com/1254860861)

Verified mainnet guard: [`0x4542E059B49391e515977D17F1E1E17bEcF8E493`](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code)

Tutela is live on Base mainnet since 2026-12-10, with four rescues on mainnet so far. It is not audited. The site is not available in the United States.

**Real and estimated.** Real on Base mainnet: the guard contract and four rescues on our own test loan (Dec 11, 2026). Estimated: the replay of the 47 past liquidations, a replay of past prices and not a forecast. Recorded on a copy of Base: the comparison with and without the guard.

## Judges: start here (2 minutes)

1. **Check any loan on Base.** Open [usetutela.xyz/health](https://usetutela.xyz/health) and paste any Base wallet address to read its health factor and margin line.
2. **Replay the recorded fork test.** Open [usetutela.xyz/judge](https://usetutela.xyz/judge), click "Replay the test run", and step through the 15% stock drop recorded on a copy of Base at block 62,300,000, not real money, alongside the two-drop comparison of `0.93` without Tutela against `1.06` with Tutela.
3. **Inspect the verified contract and real Base rescue.** Open [TutelaGuard on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) to read the deployed code, and inspect the six mainnet transactions in [A real rescue on Base](#a-real-rescue-on-base) below.
4. **Read all verification commands and measured numbers.** See [docs/technical-checks.md](docs/technical-checks.md), [FORK_FACTS.md](FORK_FACTS.md), [GLOSSARY.md](GLOSSARY.md), and [docs/adr/](docs/adr/).
5. **Run `./scripts/check-claims.sh`.** It checks each headline number against its source and prints PASS or FAIL per claim. See [Claims and sources](#claims-and-sources).

## The problem

People outside the US borrow USDC against Coinbase stock tokens on Aave V4 on Base. Some of them loop: they borrow, buy more stock, deposit it, and borrow again.

When the stock falls, a liquidator repays the loan and takes extra stock as a bonus. Liquidation protects the lender, not the borrower. The borrower usually cannot stop it in time, because they have no spare USDC or are not watching, even when the loan was in danger for hours.

- Between 2026-09-25 and 2026-11-20, stock loans on Aave V4 on Base were liquidated 47 times, across 40 borrowers. Liquidators took a median of about 5% of the debt as a bonus.
- In 27 of the 47, the borrower's wallet held under $1 of USDC at the block before the liquidation. The median was $0.39.
- In 44 of the 47, the loan's last drop under health factor 1.10 came within the 7 days before the liquidation. For those 44, the median time under 1.10 before the liquidation was about 37 hours. The other 3 were under 1.10 for the whole 7 days.
- On 2026-11-20, one AAPLc loan lost about $66.54 in stock above $1,344.44 of repaid debt after sitting below a 1.15 trigger at least one day earlier.

The data: [docs/data/liquidation-replay.csv](docs/data/liquidation-replay.csv), one row per liquidation, and the summary figures in [docs/data/README.md](docs/data/README.md).

## How Tutela solves it

- **Set once.** The borrower sets a trigger, a target and a guard limit, the most stock Tutela may withdraw, in one transaction.
- **No spare USDC.** When the loan falls below the trigger, one transaction repays part of the loan with a flash loan, sells a capped slice of one chosen stock above a price floor, and puts the unsold stock back. The borrower does not need to be online: anyone can send the rescue, and Tutela runs a keeper that does.
- **Limits in the contract.** `TutelaGuard` enforces the floor, the 2.5% band ceiling, the slice cap, the 2-minute volume budget and the 15-minute cooldown. See [Contract roles and parameters](#contract-roles-and-parameters).
- **No owner access to funds.** The owner cannot move funds, raise the fee or a cap, or upgrade the contract. See [Owner powers](#owner-powers).
- **Replay.** In our replay of all 47 liquidations, an estimate and not a forecast, Tutela could have stepped in on 31 at a median cost of about 1% of debt instead of about 5%. In 16 it could not help. See [Replay of past liquidations](#replay-of-past-liquidations).

Tutela works for the borrower.

## Proof on Base mainnet

### Source verification

| Item | Value |
| --- | --- |
| Guard contract | [`0x4542E059B49391e515977D17F1E1E17bEcF8E493`](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |
| Deploy transaction | [`0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949`](https://basescan.org/tx/0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949), Base block 68,584,132 |
| Deployed commit | `e127037`, unchanged across `contracts/`, `foundry.toml`, and `lib/` |
| Builder Code | `bc_kly0e8ts` in [config/tutela.mainnet.json](config/tutela.mainnet.json), appended to wallet writes and keeper calls |
| Keeper wallet | `0xCd7c69936C854757A70649E824CE47cCcD95B9f9`, running on mainnet since 2026-12-10 |

### A real rescue on Base

We tested Tutela with our own loan of 1.27 USDC. We borrowed a little more on Aave to set off the rescue, and Tutela repaid the loan about 3 seconds later. Check every step on Basescan. This table and the Verify page both read [docs/loan-test-proof.json](docs/loan-test-proof.json); a test keeps them equal. This run is a builder test on the builder's own wallet, not an outside user.

| Step | What it shows | Basescan |
| --- | --- | --- |
| Buy | We bought Nvidia stock tokens (NVDAc) with USDC. | [See it on Basescan](https://basescan.org/tx/0x6642d3eae72f786b8ab87a792a9b9cbd97f53e3d1e6f45dbd363e442e6f7c861) |
| Deposit | We deposited them on Aave. | [See it on Basescan](https://basescan.org/tx/0x68ab9513de2d1773020427f9dbf263b8b25f816f139fa3df6b4d3bd55081cc57) |
| Borrow | We borrowed 1.15 USDC. | [See it on Basescan](https://basescan.org/tx/0x6505186f8e0089508e55e9b48abb215bd214fbd1ad9c6623a3e5d54e84c7f50b) |
| Guard on | We turned on the guard: trigger 1.35, target 1.40. | [See it on Basescan](https://basescan.org/tx/0x15986cfb022c152dd807287f7d05e5dd34198040e65716f04d4f329d7b6ebb7e) |
| Set off the rescue | We borrowed 0.12 USDC more, straight from Aave, to go below the trigger. | [See it on Basescan](https://basescan.org/tx/0xd97a24809287122c8c2bf4837fa394a4cd44fedcddc9811f630f585481c6fcd4) |
| Rescue | Tutela sold some NVDAc and repaid the full loan. | [See it on Basescan](https://basescan.org/tx/0x2b2569640d4e19a126fb6cf0843a0ebae4bbdda736f9e92f43962abfcfea529b) |

The same test wallet had four Tutela rescues on Base mainnet on 2026-12-11; this table shows the first. Its loan page lists all four: [usetutela.xyz/loan/0x37fFaD71083Da186181ad170E589e9489D9939fa](https://usetutela.xyz/loan/0x37fFaD71083Da186181ad170E589e9489D9939fa).

### Recorded fork comparison

Recorded on a copy of Base at block 62,300,000 on 2026-12-09, not real money, from [docs/technical-checks.md](docs/technical-checks.md) and `docs/demo/runs.json`. Two 15% stock price falls hit the same loan:

| Case | Health factor after second fall | Result |
| --- | --- | --- |
| Without Tutela | 0.93 | Liquidated |
| With Tutela | 1.06 | Still open |

## Replay of past liquidations

Label: **an estimate, not a forecast, read from Base mainnet history.**

We replayed all 47 liquidations on Aave V4's Coinbase Stocks spoke on Base across blocks 51,478,830 to 61,764,831, from 2026-09-25 to 2026-11-20. None of those loans used Tutela. The replay applies Tutela's fee, tip, and 2.5% floor rules at the block before each liquidation, with a quote of each stock's Aerodrome pool at that block, assuming a 1.15 trigger and matching the liquidator's repaid amount.

- **Could have acted, 31 of 47.** The guard's estimated cost was a median of about 1% of debt, against a median of about 5% of debt lost to the liquidation bonus.
- **Could not help, 16 of 47.** 6 fell below the floor in one jump, 5 happened before Aerodrome stock pools existed on 2026-10-21, 3 came from the borrower's own borrow or withdraw seconds before liquidation, and in 2 the pool could not deliver the USDC needed.
- **Single-loan example, 2026-11-20.** An AAPLc loan lost about $66.54 above $1,344.44 of repaid debt, 4.95%, after sitting below 1.15 at least one day earlier. The replay estimates a guard cost of about $4.29, or $37.23 at worst. This is an estimate, not a promise.
- **Scale limit.** Median debt across all 47 liquidations was $21.31. These totals say nothing about larger loans.

## How it works

Tutela works from a plain wallet. The borrower signs once through Aave to grant a capped withdrawal allowance on one stock, and can revoke with one wallet call. Anyone can call `protect(borrower, zeroTip, maxRepay)` when a loan's health factor drops below its trigger; Tutela runs a keeper, and any caller earns the tip.

In one atomic transaction in [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol):

1. `TutelaGuard` borrows `repay` USDC from Morpho Blue with a 0-fee flash loan.
2. It repays that USDC into the borrower's Aave loan through Aave's Giver position manager.
3. It withdraws a bounded slice of the chosen stock through Aave's Taker position manager, sized at the floor price.
4. It runs an exact-output swap on one fixed Aerodrome concentrated-liquidity pool to raise `repay + fee + tip` USDC, reverting if the sale would breach the 2.5% floor.
5. It repays the Morpho flash loan, sends the fee to the fixed fee recipient, and sends the tip to the caller.
6. It supplies unsold stock back into the borrower's Aave loan through the Giver, or sends it to the borrower's wallet if the reserve is frozen or rejects resupply.
7. It asserts the health factor improved, updates the 2-minute budget and 15-minute cooldown, and emits `Receipt`.

The guard holds no borrow rights, holds zero tokens after any call, and is not upgradable, as stated in [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol), lines 15 to 29.

### Contract roles and parameters

- **Aave V4 enforces** the Taker withdraw allowance, lack of borrow rights, revoke, and Aave's own health checks.
- **TutelaGuard enforces** trigger, target, slice cap, 2-minute volume budget, 15-minute full cooldown, 60-second TWAP and oracle floor, 2.5% band ceiling, 25-hour feed age limit, and fee and tip bounds.
- **Fixed protocol integrations on Base** are set at deploy in [contracts/script/DeployMainnet.s.sol](contracts/script/DeployMainnet.s.sol): Aave Coinbase Stocks spoke `0x17905Db0e4A3514467539956c084180616AE7B8D`, Aave Giver `0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08`, Aave Taker `0x8481204E528735aF2F3391AD98f36E757A56D695`, Morpho Blue `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb`, USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, and Aerodrome CL factory `0x9CB220581b91b0C83223012FE69688b92aD07a76`.
- **Supported stocks and mainnet deploy slice caps.** AAPLc reserve 0 at 150,000 USDC, AMZNc reserve 1 at 449,000 USDC, GOOGLc reserve 2 at 359,000 USDC, METAc reserve 3 at 293,000 USDC, MSFTc reserve 4 at 117,000 USDC, NVDAc reserve 5 at 379,000 USDC, TSLAc reserve 6 at 84,000 USDC, and SPCXc reserve 8 at 257,000 USDC. Reserve 7 is USDC.

Fixed values in [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol), lines 113 to 145:

| Parameter | Setting |
| --- | --- |
| Trigger | 1.12 to 1.35 |
| Target | At least 0.05 above trigger, at most 1.60 |
| Fee | 0.1% of repay at deploy; owner can lower, never raise |
| Tip | 0.1% of repay, min 0.10 USDC on uncut calls, ceiling 25 USDC, hard cap 2% of repay; cut calls earn 0.1% only; 0 when `zeroTip` is set |
| Minimum repay | 5 USDC, or the live debt when it is lower; a smaller repay runs only when it equals the repay to target or the full debt |
| Price window | 60-second pool TWAP |
| Budget window | 2 minutes, capped at the stock's slice cap across all callers |
| Full cooldown | 15 minutes after a protect reaches target |
| Band ceiling | 2.5% of the slice sold |
| Max feed age | 25 hours in [contracts/src/CollateralChecks.sol](contracts/src/CollateralChecks.sol) |

The borrow and withdraw floor of 1.4 on the site is a page rule, not a contract rule.

## Architecture

```mermaid
flowchart LR
  subgraph browser["Browser"]
    pages["usetutela.xyz Next.js pages: Check a loan, Borrow, Loan page, Verify"]
    wallet["User's wallet, connected through Privy. Every write carries Builder Code bc_kly0e8ts"]
  end
  subgraph offchain["Server, off-chain"]
    api["Go HTTP API server, reads only"]
    keeper["Go keeper, its own gas wallet. Builder Code on each call"]
  end
  subgraph onchain["Base mainnet, on-chain"]
    guard["TutelaGuard"]
    spoke["Aave V4 Coinbase Stocks spoke"]
    giver["Aave Giver position manager"]
    taker["Aave Taker position manager"]
    oracle["Aave oracle on Chainlink feeds"]
    morpho["Morpho Blue"]
    pool["Aerodrome CL stock/USDC pool"]
    usdc["USDC"]
  end
  pages -- "reads" --> api
  pages -- "builds each transaction" --> wallet
  wallet -- "setup with signed Aave permits, setRule, topUp, revoke" --> guard
  wallet -- "supply, borrow, repay, withdraw, setUsingAsCollateral" --> spoke
  keeper -- "loan health" --> spoke
  keeper -- "RuleSet logs, previewProtect, then protect" --> guard
  guard -- "step 1: flashLoan of USDC" --> morpho
  morpho -- "onMorphoFlashLoan" --> guard
  guard -- "step 2: repayOnBehalfOf" --> giver
  guard -- "step 3: withdrawOnBehalfOf the slice" --> taker
  guard -- "step 4: exact-output swap" --> pool
  guard -- "step 5: supplyOnBehalfOf the unsold stock" --> giver
  guard -- "step 6: fee, tip, and the flash loan back to Morpho" --> usdc
  giver --> spoke
  taker --> spoke
  guard -- "prices and feed age" --> oracle
  spoke -- "prices" --> oracle
  api -- "loans, prices, LiquidationCall logs" --> spoke
  api -- "rules, Receipt logs" --> guard
```

**What is on-chain.** Everything that holds or moves money is on Base: `TutelaGuard` and its calls to Aave, Morpho and Aerodrome, all inside one `protect` transaction. The guard holds no tokens after any call, has no borrow rights, and is not upgradable, as stated in [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol), lines 15 to 29.

**What is off-chain.** The API server only reads the chain. The site builds each transaction in the browser, and the user's wallet signs it; neither the site nor the server holds a key that can move a user's funds. The keeper only calls `protect`, which anyone can call for a loan under its trigger. If the keeper stops, any caller can protect a loan and earn the tip.

### Code map

```text
web/                                 Next.js site
  app/health/                        Check a loan: health factor and limits for any address
  app/borrow/                        Deposit and borrow, with the site's 1.40 check
  app/loan/                          Loan page: guard state, rescues (Receipts.tsx), money panel
  app/judge/                         Verify page: the recorded fork test and the mainnet proof
  app/region/, app/terms/            The region block page and the terms
  proxy.ts                           Region block for the site
  lib/flows.ts                       Every wallet write; each one carries the Builder Code suffix
  lib/builderCode.ts                 The Builder Code suffix from the shared config
  lib/apiClient.ts                   Calls to the Go API server
backend/                             Go
  cmd/server/                        The API server binary
  internal/server/                   Its GET routes: /api/health, /api/loan, /api/guard, /api/borrow, /api/weekend, ...
  internal/loan/                     Reads of Aave and the guard, and the loan history (Receipt and LiquidationCall logs)
  internal/logindex/                 The in-memory index of those logs
  internal/nodeguard/                Shares, batches and paces the server's reads to the node
  cmd/keeper/                        The keeper binary
  internal/keeper/                   Watches loans with a rule on, sizes, simulates and sends protect
contracts/src/
  TutelaGuard.sol                    The guard: setup, setRule, topUp, revoke, protect, previewProtect, owner powers
  CollateralChecks.sol               Paused reserve, feed age and frozen reserve checks before a protect
  ISpoke.sol, AavePermits.sol,       The Aave, Morpho and Aerodrome interfaces the guard calls
  AaveV4Money.sol, AerodromeCL.sol
contracts/script/DeployMainnet.s.sol The mainnet deploy, with the pools and slice caps fixed
config/tutela.mainnet.json           Mainnet config: guard deployment, guard ABI, Builder Code, keeper wallet
```

### How a rescue runs in code

The order below is the order in the code. The unsold stock goes back before the flash loan, the fee and the tip are paid.

| Step | File | Function |
| --- | --- | --- |
| The keeper reads the guard's rules and finds a loan under its trigger | `backend/internal/keeper/keeper.go` | `Keeper.Tick`, `syncRules` (`RuleSet` and `Revoked` logs), `protectLoans`, `handle` |
| The keeper sizes the call and simulates it | `backend/internal/keeper/keeper.go`, `realchain.go` | `Keeper.size`, `RealChain.Preview` (`previewProtect`), `RealChain.Simulate` |
| The keeper sends protect | `backend/internal/keeper/inflight.go`, `realchain.go` | `Keeper.sendFirst`, `RealChain.Send` |
| Plan: repay, slice, floor, fee and tip; paused reserve, feed age and frozen reserve checks | `contracts/src/TutelaGuard.sol`, `CollateralChecks.sol` | `protect`, `_plan`, `_readFloor`, `CollateralChecks.check` |
| Morpho flash loan | `contracts/src/TutelaGuard.sol` | `morpho.flashLoan`, then Morpho calls `onMorphoFlashLoan` |
| Repay part of the Aave loan | `contracts/src/TutelaGuard.sol` | `onMorphoFlashLoan`: Giver `repayOnBehalfOf` |
| Withdraw the slice | `contracts/src/TutelaGuard.sol` | `onMorphoFlashLoan`: Taker `withdrawOnBehalfOf` |
| Exact-output sale on the Aerodrome pool, never more stock than the floor allows | `contracts/src/TutelaGuard.sol` | `_sell` (pool `swap`), `uniswapV3SwapCallback` (reverts `Oversell`) |
| Put the unsold stock back, or send it to the wallet | `contracts/src/TutelaGuard.sol` | `_resupply`: Giver `supplyOnBehalfOf`, or a transfer to the borrower |
| Morpho takes the flash loan back; the fee and the tip are paid | `contracts/src/TutelaGuard.sol` | `onMorphoFlashLoan` approves Morpho; `protect` sends the fee and the tip |
| Health check, budget and cooldown, `Receipt` event | `contracts/src/TutelaGuard.sol` | `protect` (reverts `HealthNotRaised`), `_countRepay`, `_emitReceipt` |
| The site reads the receipt | `backend/internal/loan/history.go`, `web/app/loan/[address]/Receipts.tsx` | `Reader.Read` and `historyOf` behind `GET /api/loan/{address}`; the `Receipts` component |

## Owner powers

Every `onlyOwner` function in [contracts/src/TutelaGuard.sol](contracts/src/TutelaGuard.sol):

| Power | Function | Bound |
| --- | --- | --- |
| Lower the fee | `lowerFee`, line 338 | Any raise reverts |
| Lower a slice cap; 0 disables that stock | `lowerSliceCap`, line 345 | Any raise reverts |
| Set minimum tip | `setMinTip`, line 354 | Between 0.05 and 1.00 USDC |
| Transfer or give up ownership | `Ownable2Step` transfer and renounce | Renounce ends all owner powers permanently |

The owner cannot raise a cap or the fee, change a pool or the fee recipient, move funds, or upgrade the contract. Pools and fee recipient are fixed at deploy per [ADR 4](docs/adr/0004-pools-and-fee-recipient-fixed-at-deploy.md).

**Emergency guard off without the site.** From the borrower's wallet, call `approveWithdraw(spoke, reserveId, 0x4542E059B49391e515977D17F1E1E17bEcF8E493, 0)` on Aave's Taker `0x8481204E528735aF2F3391AD98f36E757A56D695` using spoke `0x17905Db0e4A3514467539956c084180616AE7B8D` and the guarded stock's reserve ID. Setting the allowance to 0 makes every protect revert. Do not call `setUserPositionManager(Taker, false)`, because other apps using the Taker stop working too.

## Limits and risks

<details>
<summary>Show the limits and risks</summary>

The four mainnet rescues so far ran on our own test loan. No outside users yet.

Tutela is not audited, is not insurance, and cannot prevent all liquidations. Every limit below is also stated on the site and in [gitbook/limits-and-risks.md](gitbook/limits-and-risks.md).

- **Not audited.** No third-party security audit has run on `TutelaGuard`. Start small.
- **Sudden price falls.** After a sudden drop, protect waits until the 60-second price average catches up, about one window after a single jump. Protect also refuses with `FeeAtCeiling` when the Aerodrome pool fee reaches 2.5% or more, which can happen during sharp moves because pool fees scale up to 5%. In past replays the worst 5-minute Aave oracle fall was 8.09% on GOOGLc and the longest single wait was 105 seconds on AMZNc. A fast crash can jump past the floor. Protect then does not sell, and the loan can be liquidated while it waits.
- **Weekends and stale feeds.** Aave's stock feeds stop updating on Friday at 20:00 ET. Once the oldest collateral feed passes 25 hours, `CollateralChecks.sol` refuses protect with `FeedTooOld` until trading reopens on Sunday at 20:00 ET or after a Monday holiday. Between the Friday stop and the 25-hour cutoff, protect can still run, with the floor as the only guard.
- **Large loans and thin pools.** Each stock has a per-protect slice cap, 84,000 to 449,000 USDC at mainnet deploy, and a 2-minute per-borrower volume budget equal to that cap. A large loan needs multiple protects and can lose up to the 2.5% band ceiling on each slice if another trader gets in ahead of the swap. On a 2026-12-09 fork with pools pushed 1% under oracle price, measured keeper slices ranged from about 6,700 USDC on MSFTc to 124,000 USDC on NVDAc.
- **Not available in the US.** The site blocks visitors in the United States and its territories, in OFAC-sanctioned countries and regions, and when location is unknown. Only `/region`, `/terms`, and `/og.png` stay open. The block covers the site, not the chain: the contracts stay open to anyone. The IP block is best effort, a VPN bypasses it, and the site does not screen wallet addresses.
- **Loans below health factor 1.0.** Protect below 1.0 is a race with liquidators and works only if repaying and withdrawing leaves the health factor at or above 1.0. Otherwise both `previewProtect` and `protect` revert with `HealthStaysUnderOne` and move nothing. When the guard says "cannot act" for a loan under 1.0, the banner names the limit that binds and what you can do: the guard limit, so raise it; the guarded stock deposited, so deposit more; or the slice cap, which you cannot change (only the guard's owner can, with `lowerSliceCap`), so repay part of the loan.
- **Issuer and token controls.** The Coinbase B20 stock tokens have issuer pause and blocklist powers with no timelock, and Circle can pause USDC and block addresses. If a stock or USDC is paused or blocks the guard or pool, protect reverts and the loan does not change. Stock splits and dividends change the share multiplier rather than balance, and Tutela cannot verify that the oracle and multiplier moved together.

</details>

## Run and test from a fresh clone

Tools required: Foundry with `solc 0.8.30`, Go 1.26, Node 24, `jq`, `curl`, and `lsof`.

Clone with submodules and install web dependencies:

```bash
git clone --recurse-submodules https://github.com/degencodebeast/tutela
cd tutela
(cd web && npm ci)
```

`foundry.toml` sets `offline = true`. If `solc 0.8.30` is not cached on your machine yet, run `forge build --offline=false` once before `./scripts/build.sh`.

Build and run offline checks with no RPC needed:

```bash
./scripts/build.sh
./scripts/gitbook-docs.test.sh
./scripts/deploy-mainnet.test.sh
(cd web && npm run typecheck && npm run test)
```

Run the full suite on a local Anvil copy of Base mainnet at the pinned block 62,300,000, set in [config/tutela.json](config/tutela.json). Export a Base archive node in `BASE_RPC_URL`; `scripts/start-fork.sh` reads it from the environment and never prints it. Use a port in `8600` to `8699` for `FORK_PORT` so Go fork tests run without the shared-port lock on 8545:

```bash
export BASE_RPC_URL="<your Base archive RPC URL>"
export FORK_PORT=8601
./scripts/start-fork.sh
./scripts/deploy-fork.sh
./scripts/check-deployed-code.sh
./scripts/test.sh
./scripts/page-path.sh
./scripts/stop-fork.sh
```

- `./scripts/deploy-fork.sh` targets `127.0.0.1:$FORK_PORT` only and reads no mainnet RPC variable, so it cannot reach Base mainnet.
- `./scripts/test.sh` runs Foundry fork tests with `-j 1`, Go `vet` and fork tests across `backend/` including keeper scenarios, and `web` typecheck and unit tests.
- `./scripts/with-fork.sh <command>` starts the fork, runs the command, and always stops the fork.

## Built during this hackathon

- **2026-12-01:** build start, first commit.
- **2026-12-10:** guard deployed and verified on Base mainnet; site and keeper live.
- **2026-12-11:** first mainnet rescue; four rescues on our own test loan by the end of the day.
- **2026-12-12:** fixes for Safe max after a withdraw, the no-debt state and the guard's own trigger and target on Check a loan, and transaction links in the done messages.

## Claims and sources

`./scripts/check-claims.sh` runs the checks in the last column. It needs `jq`, `curl` and the web dependencies; `NO_NETWORK=1` skips the two checks that read Base mainnet.

| Claim | Source | How to check |
| --- | --- | --- |
| 47 liquidations on Aave V4's stock market on Base, 2026-09-25 to 2026-11-20 | The spoke's `LiquidationCall` logs on Base mainnet, blocks 51,478,830 to 61,764,831; the method is in the header of [scripts/count-liquidations.sh](scripts/count-liquidations.sh). The dates are also in [docs/technical-checks.md](docs/technical-checks.md):51 | `./scripts/count-liquidations.sh` prints one line with the count, the borrowers and the dates, and no address. Confirmed by running scripts/count-liquidations.sh on 2026-12-13 (47 events, 40 borrowers, 2026-09-25..2026-11-20) |
| 40 borrowers in those 47 liquidations | The same logs, by the borrower each event names; summary figure in [docs/data/README.md](docs/data/README.md) | `./scripts/count-liquidations.sh` counts the distinct borrowers and prints no address. Confirmed by running scripts/count-liquidations.sh on 2026-12-13 (47 events, 40 borrowers, 2026-09-25..2026-11-20) |
| In 27 of 47, the wallet held under $1 of USDC; median $0.39 | Summary figure, read 2026-11-25 with USDC `balanceOf` at the block before each liquidation; method in [docs/data/README.md](docs/data/README.md) | `./scripts/check-claims.sh` checks that the README and that file state the same figures; the per-liquidation values are not published, so no script recomputes them |
| For 44 of 47, a median of about 37 hours under health factor 1.10 before liquidation | Summary figure, read 2026-11-24 with Aave's `getUserAccountData` over the 7 days before each liquidation; method in [docs/data/README.md](docs/data/README.md) | `./scripts/check-claims.sh` checks that the README and that file state the same figures; no script recomputes them |
| Median liquidation bonus about 5% | Replay estimate, one row per liquidation in [docs/data/liquidation-replay.csv](docs/data/liquidation-replay.csv) (column `bonus_pct`); the method is in [Replay of past liquidations](#replay-of-past-liquidations) | `./scripts/check-claims.sh` computes the median from that file and compares it with the README |
| The 2026-11-20 case: about $66.54 above $1,344.44 of repaid debt, 4.95% | The liquidation transaction, linked from the Verify page; the figures are in [web/lib/realCase.ts](web/lib/realCase.ts):8-17. The guard cost of about $4.29 is a replay estimate | `web/lib/realCase.test.ts` checks the README figures against that file |
| Tutela could have acted on 31 of 47, not on 16; median cost about 1% against about 5% | Replay estimate, one row per liquidation in [docs/data/liquidation-replay.csv](docs/data/liquidation-replay.csv) (columns `class`, `guard_cost_usd`, `debt_repaid_usd`); the method is in [Replay of past liquidations](#replay-of-past-liquidations). The counts are also in [gitbook/limits-and-risks.md](gitbook/limits-and-risks.md):10 | `./scripts/check-claims.sh` computes the counts and the medians from that file and compares them with the README and the docs page |
| Four mainnet rescues on our own test loan, 2026-12-11 | The loan page [usetutela.xyz/loan/0x37fFaD71083Da186181ad170E589e9489D9939fa](https://usetutela.xyz/loan/0x37fFaD71083Da186181ad170E589e9489D9939fa) and the [guard on Basescan](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493); rescue 1 step by step in [docs/loan-test-proof.json](docs/loan-test-proof.json) | `web/lib/loanTestProof.test.ts` checks the rescue table against that file; open the loan page for all four |
| On a copy of Base: 0.93 without Tutela against 1.06 with Tutela | [docs/demo/runs.json](docs/demo/runs.json):24 and :32 (the health factors as recorded) and [docs/technical-checks.md](docs/technical-checks.md):42-43 | `./scripts/check-claims.sh` cuts the recorded values to two decimals and compares them with the README |

## Repo layout

| Directory | Contents |
| --- | --- |
| `contracts/` | `TutelaGuard.sol`, `CollateralChecks.sol`, deploy scripts, and Foundry tests |
| `backend/` | Go HTTP API server, Base mainnet keeper, and fork staging binaries |
| `web/` | Next.js 16 site for `/`, `/health`, `/borrow`, `/loan`, `/judge`, `/region`, and `/terms` |
| `config/` | Shared fork and mainnet configs, deploy manifests, and guard ABI |
| `gitbook/` | Source markdown for [tutela-docs.gitbook.io/tutela](https://tutela-docs.gitbook.io/tutela) |
| `docs/` | Technical checks, ADRs, guard limits, deploy runbook, and proof manifests |

## Not in this release

- Wallet address sanctions screening.
- Valuing a paused non-guarded collateral stock at 0 during sizing.

License: MIT
