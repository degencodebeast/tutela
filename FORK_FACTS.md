# Fork facts

Facts measured on a local copy of Base mainnet (Anvil fork) at the pinned block in `config/tutela.json`
(62,300,000; 2026-11-25 23:46:15 UTC). Each section has one owner; no other change writes to it.

## Aave

Owner: the Aave facts check. Tests: `contracts/test/fork/AaveFacts.t.sol` (bare Aave calls through a test-only
caller, `MoneyPathProbe`, that repays through the Giver, withdraws through the Taker and supplies back through
the Giver in one call; no guard logic). Every row: block 62,300,000, run with `./scripts/start-fork.sh`, then
the command in the row. "Stand-in" marks a fact that depends on the plain stand-in token at the stock address.

| Fact | Block | Test | Command |
| --- | --- | --- | --- |
| A withdraw that leaves the health factor under 1 is refused with `HealthFactorBelowThreshold()`, even when the same call supplies the whole slice back afterwards: Aave checks at the withdraw, not at the end of the call. (Stand-in) | 62,300,000 | `test_loanUnderOne_withdrawLeavingHealthUnderOne_isRefusedEvenWhenResupplyFollows` | `forge test --mt test_loanUnderOne_withdrawLeavingHealthUnderOne_isRefusedEvenWhenResupplyFollows` |
| A loan under 1 (0.97) can be rescued in one call when the repay comes first and the health factor right after the withdraw is at least 1 (sized to 1.02). Sized to 0.995, the same call is refused (`test_loanUnderOne_sizedTo0995_isRefused`, `forge test --mt test_loanUnderOne_sizedTo0995_isRefused`). So protect below 1 works only if repay, then withdraw, leaves the health factor at or above 1. (Stand-in) | 62,300,000 | `test_loanUnderOne_repayThenWithdrawKeepingHealthAtLeastOne_isAllowed` | `forge test --mt test_loanUnderOne_repayThenWithdrawKeepingHealthAtLeastOne_isAllowed` |
| A loan under 1 cannot release any collateral without a repay first. (Stand-in) | 62,300,000 | `test_loanUnderOne_withdrawWithNoRepayFirst_isRefused` | `forge test --mt test_loanUnderOne_withdrawWithNoRepayFirst_isRefused` |
| Supply on behalf through the Giver (`supplyOnBehalfOf(spoke, reserveId, amount, borrower)`) works inside the same call as the Taker withdraw; the stock stays collateral. When the supply fails, protect sends the rest to the borrower's wallet (next row). (Stand-in) | 62,300,000 | `test_giverSupplyOnBehalf_insideOneCall_putsLeftoverBackInTheLoan` | `forge test --mt test_giverSupplyOnBehalf_insideOneCall_putsLeftoverBackInTheLoan` |
| A frozen stock reserve (set through the spoke's `updateReserveConfig`, with the access manager's `canCall` mocked as the governance stand-in) refuses a new supply but still allows the Giver repay and the Taker withdraw. `previewProtect` passes with `restToWallet` set, and protect repays, sends the unsold rest to the borrower's wallet and lands on the preview's health factor. A Giver supply that reverts for another reason (mocked) also sends the rest to the wallet; a paused reserve is still refused (`ReservePaused`). (Stand-in) | 62,300,000 | `TutelaGuardResupplyFallbackForkTest` | `forge test --match-path contracts/test/TutelaGuardResupplyFallback.t.sol -j 1` |
| Supply on behalf needs the Giver to be the borrower's approved position manager; without it the spoke reverts `Unauthorized()`. With the stand-in, the token transfer to the Giver succeeds before the spoke check, so with the real token an earlier step could fail first. That setup signature 1 approves the Giver is unproved (setup is ticket 06). (Stand-in) | 62,300,000 | `test_giverSupplyOnBehalf_whenGiverIsNotTheBorrowersManager_isRefused` | `forge test --mt test_giverSupplyOnBehalf_whenGiverIsNotTheBorrowersManager_isRefused` |
| No minimum-debt rule on repay: a Giver repay of live debt minus 1 unit is accepted. Repay converts to drawn shares rounding down and debt reads round up, so 1 drawn share is left and reads as 2 units (0.000002 USDC). (Stand-in) | 62,300,000 | `test_repay_leavingOneUnitOfDebt_isAllowed` | `forge test --mt test_repay_leavingOneUnitOfDebt_isAllowed` |
| No minimum borrow: a borrow of 1 unit of USDC is accepted (1 drawn share, reads as 2 units). (Stand-in) | 62,300,000 | `test_borrow_oneUnitOfUsdc_isAllowed` | `forge test --mt test_borrow_oneUnitOfUsdc_isAllowed` |
| A Giver repay above the live debt takes exactly the live debt (drawn plus premium) and clears the borrow flag; `type(uint256).max` is refused by the Giver (`RepayOnBehalfMaxUintNotAllowed`; from Aave's source, not tested). The test covers a loan without premium debt and an SPCXc loan with premium debt. (Stand-in) | 62,300,000 | `test_giverRepay_aboveLiveDebt_repaysExactlyTheLiveDebt` | `forge test --mt test_giverRepay_aboveLiveDebt_repaysExactlyTheLiveDebt` |
| Aave's only dust rule is for liquidations: `DUST_LIQUIDATION_THRESHOLD` = 1000e26 value units (1e26 = 1 USD), read from `getLiquidationLogic()`. A liquidation must not leave under $1,000 of debt or collateral unless it takes all of it. Health factor threshold `1e18`. The guard's dust rule cannot conflict with an Aave minimum debt, because there is none. | 62,300,000 | `test_liquidationDustThreshold_isThousandUsd_andHealthThresholdIsOne` | `forge test --mt test_liquidationDustThreshold_isThousandUsd_andHealthThresholdIsOne` |
| Premium debt comes from collateral risk (`getReserve(r).collateralRisk`): 0 for AAPLc, AMZNc, GOOGLc, METAc, MSFTc, NVDAc, TSLAc; 1000 bps for SPCXc. A loan on the 7 stocks has no premium debt; 30 days on an NVDAc-only loan leaves premium 0. (Stand-in) | 62,300,000 | `test_premiumDebt_isZeroForTheSevenStocks_becauseTheirCollateralRiskIsZero` | `forge test --mt test_premiumDebt_isZeroForTheSevenStocks_becauseTheirCollateralRiskIsZero` |
| With SPCXc collateral, premium debt grows with time; `getUserDebt(7, user)` returns (drawn, premium), `getUserTotalDebt` = drawn + premium, and a repay pays premium first. Premium only applies to the part of the debt not covered by lower-risk collateral (the spoke sorts collateral by risk; from Aave's source, not tested). (Stand-in) | 62,300,000 | `test_premiumDebt_withSpcxcCollateral_growsWithTime_isInTotalDebt_andIsRepaidFirst` | `forge test --mt test_premiumDebt_withSpcxcCollateral_growsWithTime_isInTotalDebt_andIsRepaidFirst` |
| Health factor from spoke reads equals `getUserAccountData(user).healthFactor` exactly (3 stocks, premium debt present). Reads: for each collateral reserve `r`, `cf = getDynamicReserveConfig(r, getUserPosition(r, user).dynamicConfigKey).collateralFactor` (bps), `getUserSuppliedAssets(r, user)`, `IAaveOracle(ORACLE()).getReservePrice(r)` (8 decimals), `getReserve(r).decimals`; debt in ray = `getUserPosition(7, user).drawnShares x hub.getAssetDrawnIndex(assetId) + getUserPremiumDebtRay(7, user)`. Value = amount x price x 10^(18 - decimals). HF = sum(cf x value) x 1e14 x 1e27 / sum(debt value in ray), rounded down. (Stand-in) | 62,300,000 | `test_healthFactor_fromSpokeReads_matchesAccountData` | `forge test --mt test_healthFactor_fromSpokeReads_matchesAccountData` |
| A user keeps the collateral factor of their own config key until an action refreshes it. A withdraw (and, from Aave's source, not tested: a borrow) moves every collateral of the user to the reserve's latest key (`getReserve(r).dynamicConfigKey`), and the withdraw's health check already uses the new factor: a loan at 1.05 under the old factor cannot withdraw 0.01 NVDAc after the factor drops by 1000 bps (`test_withdraw_healthCheckUsesReserveLatestCollateralFactor`, `forge test --mt test_withdraw_healthCheckUsesReserveLatestCollateralFactor`). So the health factor after protect uses the latest factors, not the user's old ones. At this block every reserve's latest key is 0, so today they are the same. (Stand-in; governance mocked through the access manager) | 62,300,000 | `test_withdraw_movesUserToReserveLatestCollateralFactor` | `forge test --mt test_withdraw_movesUserToReserveLatestCollateralFactor` |
| Collateral factors at key 0 (bps): AAPLc 7800, AMZNc 7300, GOOGLc 7600, METAc 6500, MSFTc 7900, NVDAc 7000, TSLAc 6500, SPCXc 5500. Max liquidation bonus 10550 (SPCXc 10650), liquidation fee 1000. Every reserve's latest key is 0. No reserve paused or frozen. The test asserts the factors, the key and the flags; the bonus and fee values are read with `cast call ... 'getDynamicReserveConfig(uint256,uint32)((uint16,uint32,uint16))' <r> 0` on the fork. | 62,300,000 | `test_collateralFactorsAtKeyZero_andNoStockReservePausedOrFrozen` | `forge test --mt test_collateralFactorsAtKeyZero_andNoStockReservePausedOrFrozen` |
| All 8 stock reserves hold the same kind of token as NVDAc (code is the single byte `0xef`, 8 decimals, same hub). With the stand-in at each address, supply, collateral, Taker withdraw and Giver resupply work for each (this covers transferFrom, transfer and approve). (Stand-in) | 62,300,000 | `test_everyStockReserve_isANativeTokenLikeNvdac_andRunsTheMoneyPathWithAStandIn` | `forge test --mt test_everyStockReserve_isANativeTokenLikeNvdac_andRunsTheMoneyPathWithAStandIn` |
| Unproved on the fork: that the real native tokens transfer and approve through the guard, and the PolicyRegistry's transfer policy. The PolicyRegistry (taken as `0x8453000000000000000000000000000000000002`, which also has `0xef` code) is native too, so Anvil cannot run it. A read-only check of live Base on 2026-11-25 found all 8 stocks on transfer policy 5, which acted as a blocklist (a new address was authorized). Not reproduced here. | 62,300,000 | `test_policyRegistry_isNative_soTheForkCannotRunTheTransferPolicy` | `forge test --mt test_policyRegistry_isNative_soTheForkCannotRunTheTransferPolicy` |

## Pools

Owner: the pool measurements.

How to rerun: `./scripts/start-fork.sh`, then `forge test --match-path 'contracts/test/pools/<file>' -vv`
(the values are in the test logs), then `./scripts/stop-fork.sh`. Block is 62,300,000 unless a line says
otherwise. (Stand-in) marks a value from a test that moves stock: the stock token at its address is the
fork stand-in (`contracts/src/fork/StandInStockToken.sol`), not the native token. The pool's price, liquidity,
ticks, fee and history are the real pool state; only the stock token's code differs.

### Pools and the exact-output sale (R49, sale leg)

Test: `ExactOutputSale.t.sol`. Each stock has one stock/USDC pool at tick spacing 10 on the CL factory
0x9CB220581b91b0C83223012FE69688b92aD07a76, read with `getPool(stock, USDC, 10)`. USDC is token0 and the stock
is token1 in all 8, so a sale is a one-for-zero swap. A sale for exactly 1,000 USDC, with the maximum stock input
set from the 60 s TWAP less 2.5%, pays exactly 1,000 USDC on all 8; with the maximum one unit under the cost, it
reverts on all 8. (Stand-in)

| Stock | Pool | Stock in for 1,000 USDC (1e-8) | Cold gas, 1,000 USDC sale |
| --- | --- | --- | --- |
| AAPLc | 0xF5FCB9CDAFcE67d50AfEf298F88E709d2B946BA6 | 281,589,071 | 347,728 (Stand-in) |
| AMZNc | 0x532e0F46d1e528507FC9454d5847C231f23bDDf6 | 406,717,918 | 505,522 (Stand-in) |
| GOOGLc | 0x16c70F04C3080a127486Cdf5a4C33c066bBF47C3 | 364,547,851 | 342,307 (Stand-in) |
| METAc | 0xd072410fa13D242e1d53721Bcf7AF02e3455DC96 | 164,099,342 | 406,610 (Stand-in) |
| MSFTc | 0x2740C0faAb738F6e346e545fDE02aEF9B1A01ee7 | 203,478,819 | 352,408 (Stand-in) |
| NVDAc | 0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC | 665,485,371 | 347,607 (Stand-in) |
| TSLAc | 0x7A33000372f3F028f074182CCb9d16cBEEfBF920 | 262,757,190 | 352,118 (Stand-in) |
| SPCXc | 0x880dB7Dda4407D99508574E680d067D1164B3cFE | 782,779,959 | 356,722 (Stand-in) |

Cold sale gas for 1,000 USDC: tests `test_saleGas_<stock>`; see the gas section below for the method and for gas
at the slice cap. (Stand-in)

### Charged fee and maximum fee

Test: `ChargedFee.t.sol`.

- The call that returns the charged fee is `pool.fee()`. It is not a view: the pool asks the factory's dynamic
  swap fee module 0xC0ed888AfE87ed1AcF01D9f19bB850159e3ce434. On all 8 pools the fee a 100 USDC sale pays equals
  `fee()` read in the same block before the sale, to 1 stock unit. (Stand-in)
- The module's rule: fee = min(baseFee + |tick - mean tick over 120 s| x scalingFactor / 1,000,000, feeCap),
  from `dynamicFeeConfig(pool)` and `secondsAgo()` = 120, with the slot0 tick. It matches `fee()` exactly on all
  8 pools when no swap ran earlier in the block (at the pinned block, and in the block after a sale (Stand-in)). It does not
  hold after a swap earlier in the same block: there `fee()` keeps its value from before the block's first swap.
- A 20,000 USDC sale leaves the fee unchanged for a later sale in the same block; from the next block on, the
  moved tick raises it. So a push inside the protect transaction cannot raise its fee; a push one block earlier
  can. (Stand-in)
- Maximum fee: 50,000 ppm (5%), both the module's `MAX_FEE_CAP()` and every pool's `feeCap`. This is above the
  2.5% band ceiling. The factory's swap fee manager (0x42255e3C2d0b71a0b006243148fdF1a71d054cE0) controls the fee
  settings.

| Stock | fee() ppm | baseFee ppm | Tick distance from 120 s mean | scalingFactor (ppm per tick x 1e6) | Next-block fee after a 20,000 USDC sale (Stand-in) |
| --- | --- | --- | --- | --- | --- |
| AAPLc | 216 | 158 | 1 | 58,800,000 | 334 |
| AMZNc | 326 | 158 | 3 | 56,100,000 | 831 |
| GOOGLc | 336 | 158 | 4 | 44,600,000 | 514 |
| METAc | 295 | 158 | 5 | 27,500,000 | 543 |
| MSFTc | 413 | 158 | 5 | 51,000,000 | 1,025 |
| NVDAc | 278 | 158 | 2 | 60,300,000 | 700 |
| TSLAc | 281 | 158 | 4 | 30,800,000 | 527 |
| SPCXc | 427 | 158 | 10 | 26,900,000 | 1,368 |

TSLAc has no separate fee setting: the same base fee and cap as the others, and one of the lower scaling factors.

### TWAP window replay (R48)

Test: `TwapReplay.t.sol`. For each stock, the worst 5-minute fall of its Aave oracle (rounds from 2026-09-01 to
2026-12-01) gives a start time. The test reads the pool's own price history, one point per second, at the first
block 1,200 s after the start, and scans from 600 s before the start to that block. Lag = TWAP over pool price,
minus 1. Blocked = seconds in which pool price x (1 - fee) < TWAP x (1 - 2.5%): a small sale at the 2.5% band
ceiling cannot fill. The fee uses each pool's fee settings at the pinned block. Not counted: the oracle term of
the floor and the sale's own price impact. No stock moves (no stand-in).

| Stock (fork block, fall start UTC) | Oracle fall in 5 min | Pool fall in 5 min | Max lag at 15 / 30 / 60 / 90 / 120 s | Blocked s at 15 / 30 / 60 / 90 / 120 s | Highest fee on the path |
| --- | --- | --- | --- | --- | --- |
| GOOGLc (53,214,759; 2026-10-28 20:01:05) | 8.09% | 6.38% | 2.73 / 3.13 / 3.81 / 4.06 / 4.28% | 15 / 31 / 52 / 70 / 85 | 1.89% |
| AMZNc (53,257,970; 2026-10-29 20:01:27) | 6.00% | 11.52% | 5.17 / 5.42 / 5.82 / 6.28 / 7.36% | 94 / 96 / 109 / 117 / 129 | 4.00% |
| AAPLc (53,435,129; 2026-11-02 22:26:45) | 4.70% | 4.56% | 1.65 / 1.71 / 1.78 / 1.62 / 1.58% | 0 / 0 / 4 / 1 / 0 | 1.14% |
| NVDAc (61,274,802; 2026-11-23 14:28:56) | 4.46% | 4.54% | 0.91 / 1.19 / 1.48 / 1.87 / 2.05% | 0 / 0 / 4 / 16 / 29 | 1.24% |
| MSFTc (53,214,841; 2026-10-28 20:03:49) | 2.44% | 1.45% | 0.47 / 0.57 / 0.59 / 0.73 / 0.77% | 0 / 0 / 0 / 0 / 0 | 1.30% |
| METAc (52,943,729; 2026-10-22 13:26:45) | 2.21% | 2.81% | 0.45 / 0.77 / 1.05 / 1.22 / 1.33% | 0 / 0 / 0 / 0 / 0 | 0.38% |

- SPCXc, TSLAc, METAc: their worst oracle falls (2026-10-20, 2026-09-25, 2026-09-28) come before their pools
  start (2026-10-21 05:26 UTC): no pool history. The METAc row above is its worst fall from one hour after the
  pool start. For SPCXc (2026-10-21 06:31:45, oracle -3.03%) the pool price did not move in the replay; for
  TSLAc (2026-10-21 21:35:17, oracle -2.82%) the pool history at that block is shorter than the replay. No pool
  lag is measured for SPCXc or TSLAc, and no oracle-round replay was run for them.
- On the two worst falls, the largest lag at every window from 15 s to 120 s is above the 2.5% ceiling, because
  the pool moved in jumps (GOOGLc: about 3.7% in 8 s). So no window keeps the worst-case lag inside the band;
  protect waits instead (the blocked seconds).
- The fee spikes with the same jumps (up to 4.00% on AMZNc), because it grows with the tick's distance from its
  120 s mean.
- TWAP window: 60 s (builder decision). Measured limit, the jump case: after a jump, the floor makes protect
  wait until the TWAP catches up. At 60 s and the 2.5% ceiling, the replay waits 109 s on AMZNc (longest single
  wait 105 s), 52 s on GOOGLc, 4 s on AAPLc and NVDAc, and 0 s on MSFTc and METAc.

### baseBand and slice caps (R15, R58)

Test: `SliceImpact.t.sol`. For each stock, the largest sale (USDC out) whose price impact stays within each
impact budget. Impact = the sale's average price before the fee against the pool price before the sale. The
search stops within 100 USDC or 1%. (Stand-in)

| Stock | fee() ppm | Pool USDC | Largest sale at impact 0.25% / 0.50% / 0.75% / 1.00% / 1.50% (USDC) |
| --- | --- | --- | --- |
| AAPLc | 216 | 311,142 | 128,832 / 165,294 / 196,894 / 224,848 / 269,818 (Stand-in) |
| AMZNc | 326 | 355,733 | 99,355 / 150,075 / 182,035 / 204,269 / 236,229 (Stand-in) |
| GOOGLc | 336 | 411,062 | 89,919 / 130,865 / 166,994 / 202,319 / 268,154 (Stand-in) |
| METAc | 295 | 240,610 | 62,502 / 81,300 / 94,928 / 107,147 / 128,764 (Stand-in) |
| MSFTc | 413 | 162,031 | 100,004 / 149,373 / 158,234 / 160,765 / 160,765 (Stand-in) |
| NVDAc | 278 | 652,474 | 80,922 / 127,436 / 164,392 / 197,526 / 257,421 (Stand-in) |
| TSLAc | 281 | 244,770 | 72,188 / 139,595 / 172,104 / 186,446 / 206,525 (Stand-in) |
| SPCXc | 427 | 381,351 | 29,793 / 78,206 / 132,579 / 177,268 / 226,427 (Stand-in) |

- MSFTc at 1.00% and 1.50% is limited by the pool's USDC side, not by impact. (Stand-in)
- TSLAc separately: at this block its in-range liquidity is 2.36e13 (`pool.liquidity()`, logged by
  `test_sliceImpact_allEightPools_largestSalePerImpactBudget`); METAc's 1.70e13 is the lowest.
- TSLAc's largest sales in the table are mid-range. The smallest at 0.25% to 0.50% are SPCXc and METAc. (Stand-in)
- Caps come from one block; pool liquidity moves.

#### baseBand and slice cap per stock

Test: `SliceImpact.t.sol`, `test_sliceCap_allEightPools_largestSaleWithinBudgetLeftUnderCeiling`. Builder
decisions: band ceiling 2.5%; the TWAP lag term is the steady-fall lag with a 60 s window.

- Oracle lag: 0.5%.
- TWAP lag: worst 5-minute oracle fall of the 8 Aave stock feeds (GOOGLc, -8.09% in 300 s, 2026-10-28) x
  60 s / 2 = 0.809%, the same for every stock.
- Fee: `pool.fee()` at the pinned block.
- Impact budget = 2.5% - 0.5% - 0.809% - fee. baseBand = 0.5% + 0.809% + impact budget = 2.5% - fee, so
  baseBand + fee = the ceiling at this block's fee.
- Slice cap = the largest sale (USDC out) whose impact fits the impact budget; the search stops within 100 USDC
  or 1%, and the test checks the cap's impact is inside the budget and that the cap equals the value the gas
  tests use. (Stand-in)

| Stock | fee() ppm | Impact budget | baseBand | Slice cap (USDC) |
| --- | --- | --- | --- | --- |
| AAPLc | 216 | 1.1694% | 2.4784% | 243,079 (Stand-in) |
| AMZNc | 326 | 1.1584% | 2.4674% | 215,385 (Stand-in) |
| GOOGLc | 336 | 1.1574% | 2.4664% | 223,194 (Stand-in) |
| METAc | 295 | 1.1615% | 2.4705% | 113,726 (Stand-in) |
| MSFTc | 413 | 1.1497% | 2.4587% | 160,765 (Stand-in) |
| NVDAc | 278 | 1.1632% | 2.4722% | 217,916 (Stand-in) |
| TSLAc | 281 | 1.1629% | 2.4719% | 193,139 (Stand-in) |
| SPCXc | 427 | 1.1483% | 2.4573% | 195,144 (Stand-in) |

- MSFTc's cap is limited by the pool's USDC side (162,031 USDC), not by impact. (Stand-in)
- TSLAc separately: cap 193,139 USDC, mid-range. The smallest cap is METAc. (Stand-in)
- When the live fee is above the fee in this table, baseBand + fee passes the ceiling, the band stops at 2.5%, and
  a sale at the cap may not fill: protect reverts and retries. The highest fees on the replay paths were 4.00%
  (AMZNc) and 1.89% (GOOGLc).

### Gas of a sale and of one protect-shaped call

Each gas value is cold: setUp does every read, so the measured call is the first touch of its state in the test's
transaction. Execution gas only: add 21,000 and calldata for a transaction. The sale size is on every row. A sale
crosses more ticks as it grows, so gas grows with the sale size. (Stand-in) Every gas row is marked (Stand-in): the
stock transfers are the stand-in token's.

Sale alone (`ExactOutputSale.t.sol`, block 62,300,000, `forge test --match-path
contracts/test/pools/ExactOutputSale.t.sol -vv`; the tests check the USDC out equals the sale size; 1,000 USDC:
`test_saleGas_<stock>`; at the slice cap: `test_capSaleGas_<stock>`):

| Stock | Gas for a 1,000 USDC sale | Slice cap sale (USDC) | Gas at the slice cap |
| --- | --- | --- | --- |
| AAPLc | 347,728 (Stand-in) | 243,079 | 1,969,988 (Stand-in) |
| AMZNc | 505,522 (Stand-in) | 215,385 | 1,802,996 (Stand-in) |
| GOOGLc | 342,307 (Stand-in) | 223,194 | 1,426,553 (Stand-in) |
| METAc | 406,610 (Stand-in) | 113,726 | 1,525,867 (Stand-in) |
| MSFTc | 352,408 (Stand-in) | 160,765 | 2,847,723 (Stand-in) |
| NVDAc | 347,607 (Stand-in) | 217,916 | 1,444,273 (Stand-in) |
| TSLAc | 352,118 (Stand-in) | 193,139 | 1,679,892 (Stand-in) |
| SPCXc | 356,722 (Stand-in) | 195,144 | 1,470,933 (Stand-in) |

Protect-shaped call (`ProtectShapeGas.t.sol`, block 62,300,000, `forge test --match-path
contracts/test/pools/ProtectShapeGas.t.sol -vv`): a holder contract runs on its own loan: Morpho flash loan, spoke
repay, spoke withdraw of the slice (60 s TWAP less 2.5%), exact-output sale, supply of the unsold stock, Morpho
repay. Not included: the guard's position-manager calls, rule and price checks, fee and tip transfers, receipt
event.

| Call | Repay and sale (USDC) | Gas |
| --- | --- | --- |
| NVDAc, `test_protectShapedCall_nvdac_gas` | 1,000 | 669,976 (Stand-in) |
| AAPLc at its slice cap (the largest cap), `test_protectShapedCall_aaplcAtSliceCap_gas` | 243,079 | 2,283,918 (Stand-in) |
| MSFTc at its slice cap (the highest sale gas at a cap), `test_protectShapedCall_msftcAtSliceCap_gas` | 160,765 | 3,161,648 (Stand-in) |

- The cap calls run on loans of 2,000 stock units of collateral and 350,000 USDC debt. The tests check the repay
  equals the slice cap, the USDC debt falls by the repay (to 1 unit), the health factor rises and no unsold stock
  stays in the holder. The highest gas is the MSFTc call (3,161,648), not the largest cap. (Stand-in)
- No test ran out of gas; the default test gas limit was enough.

## Guard policy

Owner: the guard policy tests. Block 62,300,000, run with `FORK_PORT=<port> ./scripts/with-fork.sh forge test -j 1
--match-path contracts/test/<file> -vv`. Real guard and real pools unless a row says otherwise. (Stand-in) as above.

### Tip X% and the gas of the real protect (R28)

Test: `TutelaGuardTipGas.t.sol`. Each protect is uncut (the caller amount is above the guard's own repay), except the
cut 5 USDC call. Before the
measured call the test marks everything protect touches as cold again (`vm.cool`), so the gas includes first touches.
Transaction gas = execution + 21,000 + calldata gas. Prices at the pinned block: base fee 5,000,000 wei (0.005 gwei,
`block.basefee`); ETH/USD 1,689.45 from Chainlink ETH/USD on Base 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70
(`latestRoundData`, 8 decimals); L1 fee from Base's gas price oracle 0x420000000000000000000000000000000000000F
(`getL1Fee(calldata)`). Cost = (transaction gas x base fee + L1 fee) x ETH/USD.

| Protect | Repay (USDC) | Execution gas | Transaction gas | L1 fee (wei) | Cost (USDC) | Tip (USDC) | Tip / cost | Base fee where the tip only covers the L2 cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NVDAc, minimum size, `test_minimumSizeProtect_tipCoversItsGas` | 5 | 1,311,610 (Stand-in) | 1,333,346 | 508,634,543 | 0.011263 | 0.10 | 8.9 | 0.044 gwei |
| NVDAc, a stranger's 5 USDC call cut under a larger own repay, `test_cutFiveUsdcCall_tipIsUnderItsGas` | 5 | 1,311,184 (Stand-in) | 1,332,908 | 508,634,543 | 0.011260 | 0.005 | 0.44 | 0.0022 gwei |
| NVDAc at its cap, `test_nvdacCapProtect_tipCoversItsGas` | 217,916 | 2,386,413 (Stand-in) | 2,408,149 | 508,634,543 | 0.020343 | 25 | 1,229 | 6.1 gwei |
| MSFTc at its cap, `test_msftcCapProtect_tipCoversItsGas` | 160,765 | 3,884,783 (Stand-in) | 3,906,531 | 508,634,543 | 0.033000 | 25 | 758 | 3.8 gwei |

- X = 2% (`TIP_MAX_BPS` 200) = the minimum tip over the minimum repay (0.10 / 5), so a minimum-size (5 USDC) repay gets
  the whole 0.10 minimum tip and does not fall under it (`test_tipX_isTheMinimumTipOverTheMinimumRepay`). Repays under
  5 USDC (only the repay-to-target and full-debt exceptions) get 2% of the repay, under the minimum tip.
- Each tip covers at least 5 times the transaction's cost at the pinned block (the tests assert it). The minimum-size
  margin is the smallest: the 0.10 tip stops covering the L2 cost above a base fee of about 0.044 gwei (8.9 times the
  pinned block's). (Stand-in)
- If the owner raises the minimum tip above 0.10 (it can go to 1.00), a 5 USDC repay falls under it: the X% limit holds
  the tip to 0.10.
- The minimum repay (5 USDC) is checked against the same gas line: its 0.10 tip covers the minimum-size protect.
- A call is cut when the caller's amount is under both the guard's own repay (after the slice cap, the allowance and
  the dust rule) and the budget left in the window. A cut call tips only the share, min(0.10% x repay, 25 USDC), with
  no minimum tip; a cut call of 26,000 USDC tips the 25 USDC ceiling. An amount equal to or above the smaller of the
  two is uncut and keeps the minimum tip (`TutelaGuardPolicy.t.sol`, `test_tip_*`; `TutelaGuardSale.t.sol`,
  `test_dustRule_tip_*`, `test_fullDebt_tip_*`). The preview gives the tip protect pays, cut or uncut. The own repay
  counts after the slice cap, the allowance, the balance and the dust rule: with the allowance at 0.5 NVDAc the own
  repay is 71.779740 USDC, and that amount is uncut (0.10) while one unit less is cut (0.071779). (Stand-in)
- With 990 of a 1,000 USDC cap used, a call for the 10 USDC left is uncut and tips the 0.10 minimum; one unit less is
  cut and tips 0.009999. At most one such budget-left call per window gets the minimum tip, because the budget left is
  then 0 and every later call in the window is refused. A keeper's cut 950 USDC call and then a 50 USDC remainder call
  pay 0.950000 + 0.10: one minimum tip in the window. A remainder under 5 USDC (1 USDC in the test) is refused by the
  minimum repay before any tip. (Stand-in)
- Farming the borrower with small calls loses money. Twenty cut 5 USDC calls in one window tip 0.100000 USDC in total
  (20 x 0.005), the same as one 100 USDC call's share, where before each paid the 0.10 minimum (2.00 USDC). At the pinned
  block a cut 5 USDC call costs 0.011260 USDC and tips 0.005000: the caller nets -0.006260 USDC per call. The share
  covers the L2 cost of that call only under a base fee of about 0.0022 gwei, under half the pinned block's. (Stand-in)
- One window farmed in full, cap 1,000 USDC: twenty cut 5 USDC calls (0.005 each), one cut 895 USDC call (0.895), then
  the 5 USDC budget left, uncut (0.10). The borrower pays 1.095000 USDC of tips for 1,000 repaid: the 1.000000 share
  and 0.095000 more, under one minimum tip (`test_tip_farmingOneWindow_*`). (Stand-in)
- Per window, only the one budget-left call can tip more than the share. The budget-left call's tip exceeds the share
  by at most minTip - share (0.095 at a 5 USDC call, minTip 0.10); at the default minimum tip (0.10), at 5 USDC and the
  measured gas of an uncut 5 USDC call (0.011263 USDC), it nets 0.088737. Each cut 5 USDC call loses 0.006260. A 500 USDC budget-left call tips the share (0.50,
  `test_tip_largeBudgetLeftCall_tipsTheShare`).
- Limit: a remainder under the 5 USDC minimum repay is refused until the window ends (at most 2 minutes), except when
  it equals the full debt or the repay to target (`test_tip_tinyRemainderOfTheBudget_*`,
  `test_fullDebt_tip_tinyBudgetLeft_*`).
- A window edge starts a new budget: one second before it a 10 USDC call is refused; at it the call is cut and still
  tips the share, 0.010000, as in the window before (`test_tip_cutCallInTheNextWindow_stillPaysTheShare`). A cap lowered below the window's repays leaves a budget of 0, and every call
  is refused with `WindowBudgetUsed`. (Stand-in)

### Volume budget, full cooldown and the highest trigger (R2, R27)

| Fact | Test |
| --- | --- |
| Per borrower, every caller's repays in one short window (`BUDGET_WINDOW`) add up to at most the guarded stock's slice cap. A protect that would pass it is refused with `WindowBudgetUsed(repaidInWindow, repay, cap)`; the guard never shrinks the repay. A new window starts with the first protect after the old one ends. The window counts the repay the guard made, never the caller's amount. `budgetLeft(borrower)` reads what is left: the whole cap in a fresh window, and 0 during the full cooldown, when no protect runs. | `TutelaGuardPolicy.t.sol` (`test_budget_*`), `TutelaGuardCooldown.t.sol` (`test_budget_*`) |
| A protect after which Aave's health factor is at or above the rule's target stops every protect for that borrower for 15 minutes (`InCooldown(endsAt)`); from `endsAt` on it runs again. A protect that leaves the loan under the target starts no cooldown. The budget and the cooldown belong to the borrower and stay through revoke and setup again. A health factor exactly at the target counts as reached. (Stand-in) | `TutelaGuardCooldown.t.sol` |
| The highest trigger, 1.35, works: with the closest target (1.40) and the highest (1.60), protect from just under 1.35 brings the loan to the target. 1.35 is under the page's 1.4 safe limit and 1.35 + 0.05 fits under the 1.6 highest target. (Stand-in) | `TutelaGuardRefusals.t.sol`, `test_highestTrigger_*` |

### The budget window: 2 minutes, not measurable on a fork (R2)

Known limit of fixed windows: a window ends at a set second, and the next protect starts a new one with the whole cap.
So repays of almost two caps can land within 1 second across a window edge: in the test setup with a 1,000 USDC cap,
5 USDC at the window's start, 995 USDC one second before its end, then 1,000 USDC at its end, 1,995 USDC within 1 s.
This matches the spec (a new window starts when the old one ends) and is accepted: today's pools cannot fill a second
slice at the cap anyway (below), and the band and the floor still limit each sale.

Test: `TutelaGuardWindow.t.sol`. A fork has no arbitrage, so no trader refills a pool after a sale: the fork can show
the guard's own recovery (the 60 s TWAP and the fee's 120 s mean tick), not the market's. Each test puts the pool at
the oracle price, borrows a $1.6M loan to health factor 1.02 (rule 1.35 / 1.60), sells one slice at the deploy cap
through a first guard, moves the Aave oracle to the pool's new price, then tries a second slice at the cap through a
second guard on the same loan (its own budget unused). (Stand-in)

- After 120 s with no trade, the TWAP equals the pool's price (within 0.01%) and the fee is no higher than before the
  sale, on every stock tested.
- AAPLc, AMZNc, GOOGLc, METAc, TSLAc, SPCXc: the first slice leaves less USDC in the pool than one cap. The second
  slice at the cap is refused `Oversell` at 120 s and at 600 s, the pool asking more than a million times the floor's
  maximum stock.
- NVDAc: about 392,756 USDC stays in the pool, but the second slice needs about 0.36% more stock than the floor's
  maximum (1,550.20 against 1,544.56 NVDAc), at 120 s and at 600 s alike: the deeper liquidity is thinner.
- MSFTc: its pool holds about one cap of USDC; moved to the oracle price, even the first slice at the cap is refused
  `Oversell`.
- So the window stays at its start value, `BUDGET_WINDOW` = 2 minutes: long enough for the TWAP and the fee to settle,
  with the slice sized by the keeper's simulation. The market's own recovery is not measured.

### A loan under 1: the preview refuses what Aave would refuse

Tests: `TutelaGuardUnderOne.t.sol`, `test_previewRefuses_whenTheCallerAmountLeavesTheLoanUnderOne`
(`TutelaGuardInvariant.t.sol`), `test_protectBelowOne_at097_capTooSmall_previewAndProtectRefuse`
(`TutelaGuardProtect.t.sol`). (Stand-in) for every row.

| Fact | Test |
| --- | --- |
| Protect repays first, then withdraws, and Aave checks the health factor right after the withdraw (rows at the top of this file). A loan under 1 whose repay is set by a limit too small to bring it to 1 was refused by Aave with `HealthFactorBelowThreshold()` (0x851aedc1) while `previewProtect` passed: each of the five cases below reverted that way on the real spoke before the guard check. Now the preview and protect both refuse first with `HealthStaysUnderOne(limit, healthFactor)`, and nothing moves. | `test_underOne_*_refuses` |
| The limit codes: 0 the caller's amount (100 USDC at 0.97), 1 the window's budget left (900 of a 1,000 USDC cap used at 1.05, then a call for the 100 left at 0.97), 2 the slice cap (1,000 USDC at 0.97), 3 the withdraw allowance (3 NVDAc at 0.97), 4 the guarded stock supplied (3 NVDAc beside 1,000 AAPLc at 0.97). | `test_underOne_callerAmount_refuses`, `..._windowBudget_...`, `..._sliceCap_...`, `..._allowance_...`, `..._guardedStock_...` |
| The guard's modeled health factor after the withdraw (FORK_FACTS row on the health factor from spoke reads) reads a little above Aave's, by 7.8e6 to 13.6e6 wei (about 1e-11) at four repays from 536.75 to 2,000 USDC on a loan at 0.996: Aave's repay lowered the debt by 1 USDC unit less than the repay in 3 of the 4, and both its repay and withdraw round their shares in Aave's favour. At the boundary the plain model said 1.000000000006 for a repay Aave refused (536.748151 USDC); Aave let 536.748152 through. The size of that rounding grows with Aave's indices: a repay burns whole drawn shares (rounded down), so the debt can fall by up to one drawn share's worth less than the repay, and one drawn share is worth the drawn index in USDC units; a withdraw burns whole supply shares (rounded up), so the stock can fall by up to one supply share's worth more than the slice. Measured on the fork (60 repays and withdraws each): the largest repay shortfall was 0.98 USDC units at the fork's drawn index 1.0048, and 1.99 units 30 years on at index 2.0135; the withdraw never took more than the slice (the stock reserves' supply index is exactly 1). This bound is measured on the fork, not proven from source: the Spoke source is not in this repository. Per rounding step the measured error stays under one share's worth: under ceil(drawn index) USDC units for the repay, under ceil(supply index) stock units for the withdraw. So the check models a repay smaller by ceil(drawn index) + 1 USDC units (3 today) and a slice larger by ceil(supplied / supply shares) + 1 stock units (2 today). On the fork the drawn index grows by about 0.0338 a year (1.0048 at the fork's block, 2.0516 after 31 years, 3.0984 after 62): in 5 years it is about 1.17 and the margin stays 3 units; a fixed 2 units would cover the repay step alone only until the index reaches 2, about 29 years at this rate. At the fork's block the guard's smallest accepted repay on this loan is 534.047189 USDC, where Aave's health factor right after the withdraw is 1.0000000000507. 62 years on (drawn index 3.098) the boundary test passes as well. At NVDAc's price the slice margin covers the repay rounding by itself: 2 NVDAc units are worth about 3.6 USDC units, so on these two loans a repay margin of 0 or 1, or a slice margin of 0 or 1, still passes; only both margins at 0 fail (the guard accepts a plan Aave refuses). Two more boundary tests hold the slice margin out: the loan opens at a health factor of 100, so the stock's oracle price falls to a few percent before the loan reaches 0.97, and a stock unit is worth under 0.1 USDC units. At the fork's index a repay margin of 0 fails there, and 1 passes (the repay shortfall stays under 1 unit). 62 years on (index 3.098) a repay margin of 1 fails, and 2 happens to pass at that boundary (the shortfall is the repay modulo one share's worth, so it varies with the amount). No fork state pins the slice margin: the stock reserves' supply index is exactly 1, so a withdraw never took more than the slice, and slice margins of 0 and 1 pass every boundary test. It stays as a guard against a supply index above 1. | `test_underOne_boundary_matchesTheSpoke`, `test_underOne_boundary_atARaisedDrawnIndex_matchesTheSpoke`, `test_underOne_boundary_atALowStockPrice_pinsTheRepayMargin`, `test_underOne_boundary_atARaisedIndexAndALowStockPrice_pinsTheRepayMargin` |
| A health factor of exactly 1.0 after the withdraw is not reachable with whole USDC units here (one unit moves it by about 4e6 wei), so the boundary test checks the guard's smallest accepted caller amount: Aave lets it through with a health factor of at least 1 and at most 1 + 1e-9, the protect passes, and one unit less the preview refuses. | `test_underOne_boundary_matchesTheSpoke`, `test_underOne_boundary_atARaisedDrawnIndex_matchesTheSpoke`, `test_underOne_boundary_atALowStockPrice_pinsTheRepayMargin`, `test_underOne_boundary_atARaisedIndexAndALowStockPrice_pinsTheRepayMargin` |

### Refusals and the guard off from the wallet alone

Test: `TutelaGuardRefusals.t.sol`. (Stand-in) for every row.

| Fact | Test |
| --- | --- |
| The borrower removes the Giver or the Taker with `spoke.setUserPositionManager(manager, false)`: protect reverts `Unauthorized()` and nothing moves. `previewProtect` still returns a plan: it reads no approval. | `test_giverApprovalRemoved_*`, `test_takerApprovalRemoved_*` |
| Guarded stock supplied, or the allowance left, under one minimum slice: protect and the preview refuse `RepayBelowMinimum(repay, 5e6)` with repay under 5 USDC. | `test_guardedStockUnderOneMinimumSlice_isRefused`, `test_allowanceLeftUnderOneMinimumSlice_isRefused` |
| Guard off with no Tutela site, one call from the borrower's wallet: TakerPositionManager 0x8481204E528735aF2F3391AD98f36E757A56D695 `approveWithdraw(spoke 0x17905Db0e4A3514467539956c084180616AE7B8D, reserveId of the guarded stock, spender = the guard, amount 0)`. The allowance left becomes 0 and every protect refuses `RepayBelowMinimum(0, 5e6)`. The guard's rule stays on (`ruleOf(borrower).active`), so a status must read the allowance too. | `test_guardOffWithNoSite_takerApproveWithdrawZero_protectIsRefused` |
| The borrower supplies then withdraws all of a non-guarded stock and turns its collateral flag off with `spoke.setUsingAsCollateral(reserveId, false, borrower)`. A stranger's 1 unit supplied on the borrower's behalf through the Giver leaves the flag off, and a pause of that stock does not stop protect. With the flag left on (Aave keeps it on after a full withdraw), the stranger's 1 unit makes protect refuse `ReservePaused` during the pause. | `test_flagTurnedOff_*`, `test_flagLeftOn_*` |

## Deploy and walking path

Owner: the wiring. Block 62,300,000. Run: `FORK_PORT=<port> ./scripts/deploy-fork.sh`, then `./scripts/check-deployed-code.sh`.

| Fact | Evidence |
| --- | --- |
| `deploy-fork.sh` deploys only the real guard. It writes `config/deployments/fork.json` (guard address, deploy block) and `config/abi/TutelaGuard.json` (the Foundry build's ABI, equal to `forge inspect TutelaGuard abi`). One address and one ABI are the whole shared guard config. | `scripts/deploy-fork.sh`; `TestLoad_forkConfig_namesOneRealGuardAbi` |
| The code on the fork equals the Foundry build once the immutable byte ranges (`immutableReferences`, 52 at this build) are zeroed in the deployed code: both hash to 0x73d47541a2d0d73d50b4407b071cbe7e5da073a299ccb4bef67f3ff08e262077 (solc 0.8.30, optimizer 200 runs, evm osaka; 2026-12-09, contracts/src as at integration/v1 6bda77f, after the guard change for a failed supply back through the Giver: the deploy build; creation code keccak 0x9eb333dad203f9fa9ca2374be77a8df1ee481f7071d58cac7869886f72697837). The build before that change hashed to 0xdc905e06...cbe6 with 51 ranges. Unmasked, the two differ (the deployed code holds the constructor's values). Base mainnet, 2026-12-10, guard 0x4542E059B49391e515977D17F1E1E17bEcF8E493 (deploy block 68,584,132): the deployed code masks to 0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8, not to 0x73d47541...2077. The two differ only in bytes 22080 to 22111 of 22,123: the IPFS metadata hash in the CBOR tail, because that first build ran in a different location than the build that deployed. Run against a build from the checkout that deployed, `scripts/check-guard.sh` exits 0 with `ok    code equals the build (immutables masked): 0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8` and all 28 values ok. | `scripts/check-deployed-code.sh`, `scripts/check-deployed-code.test.sh`, `scripts/check-guard.sh` |
| The mask also hides a wrong constructor value: with the fee recipient's two immutable ranges rewritten by `anvil_setCode` (`feeRecipient()` then reads 0x...dEaD), the masked hashes stay equal. So the check then reads every constructor value through its getter (spoke, giver, taker, morpho, usdc, feeRecipient, owner, pendingOwner = 0, the pool and slice cap of each of the 9 reserve ids, feeBps, minTip) and compares it with the intended values: the real deploy passes all 29 checks, the rewritten one fails on `feeRecipient`. Fork at the latest block (68,183,251, 2026-12-09), not pinned. | `scripts/check-guard.sh`, `scripts/check-guard.test.sh`, `scripts/fixtures/guard-intended-fork.json` |
| The guard pays the tip to its caller, and USDC refuses a transfer to the zero address (`ERC20: transfer to the zero address`). A protect check called from the zero address fails for a loan that can be protected; the page's check calls from a fixed non-zero address. | `TestLoanRoute_stagedLoanUnderTrigger_showsHealthFactorAndProtectWouldSucceed` |
| A loan staged for the guard is armed without a signature, because an Anvil dev account carries delegation code on Base and the setup signature fails (see Page and wallet). `fork.ArmGuard` writes the rule into the guard's storage (the rules mapping sits at slot 21) and sends the Giver and Taker approvals and the Taker withdraw allowance as direct calls from the impersonated borrower. The rule reads back through `ruleOf`, field by field. | `TestArmGuard_onFork_ruleReadsBackFieldByField_andProtectPreviewRuns` |
| A keeper protect on an armed staged loan (rule 1.15 / 1.25, allowance 10 NVDAc) goes through and the guard emits `Receipt` with the health factor after above the 1.15 trigger. (Stand-in) | `TestLoanRoute_afterKeeperProtect_listsTheGuardsReceipt` |
| An address with no rule is refused with `RuleOff()`. | `TestSeam2_noRule_theGuardRefusesWithRuleOff_andTheKeeperSendsNothing` |

## Page and wallet

Owner: the loan page. Test: `web/e2e/loan-guard.spec.ts` (run by the verify skill), block 62,300,000.

| Fact | Evidence |
| --- | --- |
| The borrower can approve or remove position managers by a direct call from their own wallet, with no signature: `spoke.setUserPositionManager(positionManager, approve)` with `msg.sender` = the user. An `eth_call` from the borrower for `(Giver, false)` does not revert, and the page test removes the Giver this way (fork case 1) and the status becomes "Guard cannot act". So a later "Restore approvals" in one transaction is possible with no Tutela contract code; for now the page restores them by "Turn off and on again" (revoke, then setup). | fork case 1 in `loan-guard.spec.ts` |
| Every Anvil dev account carries an EIP-7702 delegation on Base (code starts `0xef0100`). Aave checks such an account's signatures through the delegate (EIP-1271), which refuses them, so setup reverts with `InvalidSignature()` (`0x8baa579f`). A page test on the fork clears the code of its borrower (`anvil_setCode`). | `loan-guard.spec.ts`, `beforeAll` |
| Anvil's next block takes the real clock, while the last forked block is old. A signature deadline from the last block time alone has already passed on the fork, so the page uses the later of the chain time and the computer's time, plus 30 minutes. | `web/lib/flows.test.ts`, "deadline" |
| The spoke's EIP-712 domains are read back and match `("Spoke", "1")` and `("TakerPositionManager", "1")` with chain id 8453. | domain separators compared on the fork |
| Wagmi 3.6.9 core has no `dataSuffix` option, so the page uses viem and passes `dataSuffix` on every write; the calldata of each write ends with the ERC-8021 Builder Code suffix, read back from the chain. | `loan-guard.spec.ts`, last test |
| A read in flight while a block is applied: on an Anvil fork, an `eth_call` that is waiting or running when a block is applied reverts with no data (code 3), whatever block it names (calls pinned to the block before reverted as often). A real node serves one call from one block state. Measured: no transaction, 0 of 16118 calls revert; with one transaction per trial, 1729 of 16202 revert, all of them ended after the block. A borrow takes about 280 ms to mine when its state is cold, long enough for the page's own debounced after read to overlap it (page logs: send 03:41:49.138, read start 49.149, block applied 49.5646, revert 49.5650). The page therefore starts no after read while it sends a write (`web/lib/afterSchedule.test.ts`). Limit: another overlapping read (a second tab, the keeper) can still hit the revert on a fork. | `web/lib/afterSchedule.test.ts`, `page-isolation.test.sh` |

## Borrow screen

Owner: the borrow screen. Tests: `backend/internal/loan/borrow_fork_test.go` and `web/e2e/borrow.spec.ts`, block 62,300,000.

| Fact | Evidence |
| --- | --- |
| A `spoke.supply` does not turn the supplied stock on as collateral: `getUserReserveStatus(reserveId, user)` reads `usingAsCollateral = false` right after a first supply. The borrow screen sends `setUsingAsCollateral(reserveId, true, user)` itself, only when the status reads false. (Stand-in) | `TestReadBorrowAfter_matchesAavesHealthFactorAfterTheRealDepositAndBorrow` (log line) |
| Aave's variable borrow rate on USDC is `Hub.getAssetDrawnRate(assetId)` in RAY (1e27), with the hub and asset id from `spoke.getReserve(7)`. At the pinned block it is 33325985378565037437534972, about 3.33% a year; it moves slightly with each later block (interest). The spoke has no rate method. | `TestReadBorrowRate_equalsTheHubsDrawnRate` |
| R36: for a new borrower who deposits 5 NVDAc and borrows 400 USDC, the health factor the server computes before the writes differs from Aave's own after the real writes by about 3e-9 (Aave lower): interest accrues on the debt between the read and the borrow block, and Aave rounds share conversions. The test names a tolerance of 1e-6. The page shows the value rounded down to two decimals and reads it again right before the first write. (Stand-in) | `TestReadBorrowAfter_matchesAavesHealthFactorAfterTheRealDepositAndBorrow`, `borrow.spec.ts` |

## Weekend line

Owner: the weekend line. Tests: `backend/internal/weekend/` and `backend/internal/server/weekend_fork_test.go`, block 62,300,000 (chain time 1795650375).

| Fact | Evidence |
| --- | --- |
| The three Chainlink 24/7 feeds exist at the pinned block. `description()` reads "Coinbase NVDA (24/7)", "Coinbase TSLA (24/7)", "Coinbase GOOGL (24/7)", `decimals()` is 8 for all three and `latestRoundData()` answers are positive (NVDA 149.92, TSLA 379.885, GOOGL 273.58). | `cast call` at block 62,300,000 on the fork, 2026-12-02; `TestWeekendFeeds_threeFeedsOnFork` |
| Update gaps (seconds between the `updatedAt` of consecutive rounds, the last 120 rounds of each feed at the pinned block): NVDA largest 9,245 (median 571, span 118,276); TSLA largest 16,930 (median 692, span 201,629); GOOGL largest 52,230 (median 1,381, span 454,413). The largest gap of the three is 52,230 s. At the pinned block the latest update of NVDA was 1,136 s old, TSLA 9,867 s and GOOGL 10,164 s. | `getRoundData(latest - k)` for k = 0 to 119 on each feed, 2026-12-02 |
| Two weeks of rounds on Base mainnet, read only (`AnswerUpdated` logs of each feed's aggregator, blocks 61,267,371 to 68,179,370, 2026-11-23 14:24 to 2026-12-09 14:24 UTC, two weekends and Thanksgiving; round ids continuous, no hole): NVDA 717 rounds, largest gap 55,651 s (Sat 11-28 11:16 to Sun 11-29 02:44); TSLA 346 rounds, largest 86,419 s (Sat 11-28 03:19 to Sun 11-29 03:20); GOOGL 236 rounds, largest 86,420 s (Fri 11-27 18:04 to Sat 11-28 18:05). All three updated on both Saturdays and Sundays. The largest gap of the three is 86,420 s, about one day: the 120-round window above had missed it. | `cast logs` on the three aggregators (`aggregator()` of each proxy, phase 1), read 2026-12-09 |
| The feed age limit is min(3 x the largest gap, 25 h) = min(259,260 s, 90,000 s) = 25 h (90,000 s), the named setting `MaxFeedAge` in `backend/internal/weekend/feed.go` (2026-12-09; it was 156,690 s from the 120-round window). Past it the Chainlink estimate is not used and the stock shows "no weekend estimate for this stock". | `TestMaxFeedAge_isTheSmallerOfThreeTimesTheLargestGapAnd25Hours`, `TestFeedPrices_refusesAnAnswer26HoursOld` |
| The 86,420 s gap is the feeds' 24 h heartbeat, so the 25 h limit leaves about 1 h for a late heartbeat round. Lateness past 86,400 s over each feed's whole history (round 1 to the latest, 2026-11-04 to 2026-12-09, `AnswerUpdated` logs, round ids continuous): TSLA 3 heartbeat rounds, at most 19 s late; GOOGL 3, at most 20 s late; NVDA none (it updated more often; its largest gap is 83,628 s). The largest lateness, 20 s, is far under the 1 h margin. Read 2026-12-09. | `cast logs` on the three aggregators from their first round |
| Aave's own stock prices are not on 24/7 feeds (2026-12-09, block 68,179,370, read only). For each stock reserve, `ORACLE().getReserveSource(r)` on the spoke is the same Chainlink proxy as in `backend/internal/gap/gap-history.json`, with the same current aggregator, and its `description()` has no "(24/7)": "Coinbase AAPL", "Coinbase AMZN", "Coinbase GOOGL", "Coinbase META", "Coinbase MSFT", "Coinbase NVDA", "Coinbase TSLA", "Coinbase SPCX". Over the same two weeks each of these paused every weekend: largest gaps 173,356 s to 207,749 s, each from Friday or early Saturday UTC to Monday 01:00 UTC; AAPL, GOOGL, MSFT, NVDA and TSLA had no Saturday update, AMZN, META and SPCX one or two in the first hour of Saturday UTC (Friday evening in New York). | `cast call` and `cast logs` on Base mainnet, 2026-12-09 |
| Anvil's next block takes the real clock while the pinned block is old, so on a fork that has mined a block the feed answers look about a week old. The fork test measures the age from the pinned block's time. | block timestamps on the fork |

## Before the mainnet deploy

Owner: the early mainnet checks. Reads of Base mainnet only (`cast call`, `cast logs`, `eth_simulateV1`); nothing sent or
signed. Simulation runs give each block's calls with `validation: false` and a zero base fee.

### Seam 1 at the latest block

Run 2026-12-09: `FORK_LATEST=1` fork, the test block (`fork.blockNumber`, set in a local copy of `config/tutela.json` only
and restored after) = 68,183,468, `forge test -j 1`: 26 suites, 285 passed, 25 failed of 310. Pass rule at the latest
block: no guard-behavior failure; each failure of a fact measured at the pinned block (62,300,000) is listed with its
group. No failure here is guard behavior: each checks a value measured at the pinned block, or a setup that needs that
block's pools or prices. The test values stay as they are (a latest-block mode for these tests is a later change).

- A, slice caps measured at the pinned block, against today's pools (rerun at the new deploy caps: Deploy caps below):
  `test_capSaleGas_aaplc`, `test_capSaleGas_msftc`, `test_capSaleGas_tslac` (AboveMaxInput);
  `test_protectShapedCall_aaplcAtSliceCap_gas`, `test_protectShapedCall_msftcAtSliceCap_gas` (underflow: the cap is
  above the pool's USDC side); `test_sliceCap_clearsItsPoolWithinTheBand_onAllEightStocks` (Oversell, AAPLc);
  `test_sliceCap_allEightPools_largestSaleWithinBudgetLeftUnderCeiling` (AAPLc 99,311 against 243,079);
  `test_msftcCapProtect_tipCoversItsGas` (Oversell); `test_nvdacCapProtect_tipCoversItsGas` (own repay 204,230 against
  217,916); `test_window_aaplc_firstSliceTakesThePoolsUsdc_secondNeverFills`,
  `test_window_tslac_firstSliceTakesThePoolsUsdc_secondNeverFills` (Oversell on the first slice);
  `test_window_googlc_firstSliceTakesThePoolsUsdc_secondNeverFills`, `test_window_metac_firstSliceTakesThePoolsUsdc_secondNeverFills`,
  `test_window_amznc_firstSliceTakesThePoolsUsdc_secondNeverFills` (the pool now holds more USDC than one old cap);
  `test_window_nvdac_secondSliceNeedsAboutAThirdOfAPercentOverTheFloor` (the second slice now fills: the pool is
  deeper); `test_worstSteadyFall_nvdac_capAmountOversells_smallerAmountSellsAboveTheFloor` (the fixed smaller slice
  now oversells). 15 tests.
- B, pool fees and bands read at the pinned block: `test_largeSale_feeChargedIsTheFeeTheGuardRead` (AAPLc pinned fee 334
  against 216), `test_largeSale_allEightPools_raisesTheFeeFromTheNextBlockOnly`,
  `test_effectiveBand_isTheCeilingLessTheLiveFee_onAllEightStocks`, `test_feeRise_movesOnlyTheEffectiveBand_notTheFloor`,
  `test_previewProtect_readsTheFeeUnderStaticcall_atThePinnedBlock`. 5 tests.
- C, prices at the pinned block: `test_gasPrices_atThePinnedBlock` (ETH 1,488.34 against 1,689.45),
  `test_everyCaseAtEveryMove_matchesTheSpokesHealthFactor` (the fixture's NVDAc price is the pinned spoke price),
  `test_receipt_carriesEveryFieldOfTheProtect`, `test_receipt_realisedPriceFromItsOwnFields_isAtOrAboveTheFloor` (the
  setup needs the TWAP under the fallen oracle; today the pool sits above it). 4 tests. A real protect with its receipt
  read back at the latest block: the unpinned rehearsal below.

Pool USDC sides, block 62,300,000 (2026-11-25) against block 68,185,382 (2026-12-09), whole USDC: AAPLc 311,142 ->
162,944; AMZNc 355,733 -> 779,414; GOOGLc 411,062 -> 620,506; METAc 240,610 -> 609,379; MSFTc 162,031 -> 144,124; NVDAc
652,474 -> 544,178; TSLAc 244,770 -> 129,985; SPCXc 381,351 -> 364,887.

### Deploy caps

Test: `contracts/test/pools/DeployCaps.t.sol`, run on `FORK_LATEST=1` forks with the test block (`fork.blockNumber`, set in
a local copy of `config/tutela.json` only) set to the fork head, `FORK_PORT=<port> forge test -j 1 --match-path
contracts/test/pools/DeployCaps.t.sol -vv`. Two runs: 2026-12-09, fork block 68,199,564, measures read at block 68,199,639
(after the pool move and 150 s); and 2026-12-10, fork block 68,535,732, measures read at block 68,535,807. For each stock
the pool is moved to the Aave oracle price; a $1.6M loan at health factor 1.02, rule 1.35 / 1.60, guarded with no binding
cap; a binary search (to 100 USDC) finds the largest repay whose protect goes through within the band at the fee of that
moment (the measured cap). The deployed cap is 80% of the measured cap at the later block, rounded down to 1,000 USDC,
with one exception: METAc keeps its earlier cap (see the rule and the numbers below).
`contracts/script/DeployMainnet.s.sol` holds the deployed caps (`scripts/deploy-mainnet.test.sh` checks they equal the
Deployed cap column). Cost = the oracle value of the stock sold less the USDC received, over that value. Second slice = one
slice at the measured cap, the oracle follows the pool to its new price, 120 s with no trade, then another slice at that
cap (as in `TutelaGuardWindow.t.sol`; a fork has no arbitrage). (Stand-in)

All figures in whole USDC. Pool USDC side, first refused repay, cost and gas are read at block 68,535,807 (fork block 68,535,732). No stock fills a
second slice 120 s after the first at the new measured cap.

| Stock | Measured cap at 68,199,564 | Measured cap at 68,535,732 | Pool USDC side | First refused (all Oversell) | Cost at the measured cap | Execution gas at the measured cap | 80% of the new measure, down to 1,000 | Deployed cap (USDC) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AAPLc | 172,394 | 188,435 | 188,804 | 188,528 | 2.109% | 5,426,548 | 150,000 | 150,000 |
| AMZNc | 528,415 | 561,546 | 620,808 | 561,622 | 2.487% | 2,856,993 | 449,000 | 449,000 |
| GOOGLc | 410,926 | 449,555 | 559,350 | 449,624 | 2.489% | 3,446,687 | 359,000 | 359,000 |
| METAc | 366,982 | 336,506 | 452,060 | 336,562 | 2.492% | 2,310,799 | 269,000 | 293,000 |
| MSFTc | 178,093 | 146,835 | 147,123 | 146,907 | 0.795% | 2,701,081 | 117,000 | 117,000 |
| NVDAc | 414,418 | 473,821 | 533,546 | 473,887 | 2.485% | 5,820,573 | 379,000 | 379,000 |
| TSLAc | 177,781 | 105,218 | 105,373 | 105,270 | 1.129% | 3,246,765 | 84,000 | 84,000 |
| SPCXc | 273,718 | 321,545 | 515,580 | 321,608 | 2.482% | 3,115,187 | 257,000 | 257,000 |

Deployed cap notes:

- The cap is an upper bound only. The 2.5% band bounds every sale, the keeper cuts the size to what fills inside the band,
  and the owner can only lower a cap, so a cap set at a thin moment would be lost for good.
- Rule for a cap that falls (80% of the new measure under the earlier cap): a protect matters most in a fall, when the
  pool fee is high. A cap above what fills makes the keeper send only 70% to 80% of the largest size that fills, which can
  be less than a lower cap that fills in full. So the cap is the one whose keeper size is larger with the pool at the
  oracle price and the pool fee set to 2.0%; on a tie, the higher cap. The keeper size is the cut-path search
  (`_keeperSize`), read at fork block 68,535,732 (one fresh fork per run).
- Five caps rise to 80% of the new measure: AAPLc, AMZNc, GOOGLc, NVDAc, SPCXc.
- Three caps fall; the keeper size in USDC, calm (pool fee 0.0158%, uncut fills = the cap is sent in full) and at a 2.0% pool
  fee:
  - TSLAc: earlier cap 142,000 sends 78,926 calm and 73,775 at 2.0%; 84,000 sends 84,000 at both. Deployed 84,000.
  - MSFTc: earlier cap 142,000 sends 142,000 calm and 98,927 at 2.0%; 117,000 sends 117,000 at both. Deployed 117,000.
    The calm cost of the lower cap: 117,000 against 142,000. From the highest fee at which 142,000 still fills (1.84%) to
    about 2.2% the earlier cap sends less (2.05%: 89,235 against 117,000); at 2.2% the two are equal (52,411 against
    52,410).
  - METAc: earlier cap 293,000 sends 293,000 calm and 55,149 at 2.0%; 269,000 sends 269,000 calm and 55,148 at 2.0%. The
    earlier cap sends at least as much at both, so METAc stays at 293,000.
- Five measured caps are set by the band at 2.482% to 2.492% against the oracle, just under the 2.5% ceiling: AMZNc,
  GOOGLc, METAc, NVDAc, SPCXc. AAPLc, MSFTc and TSLAc are set by the pool's USDC side.
- At the measured caps no stock fills a second slice 120 s after the first. On MSFTc and TSLAc the first slice takes
  nearly all of the pool's USDC and the guard refuses the second slice before the sale.
- A cap only bounds the repay: the guard repays the smallest of the repay to the target, the live debt, the cap, and
  what the allowance and the supplied stock allow (`TutelaGuard._plan`), and withdraws only the slice that repay needs at
  the floor price. A loan whose repay to the target is under the cap never meets it:
  `test_protect_repaysToTarget_countingTheWithdrawnStock_andLandsAtTheTarget` lands a 100 NVDAc loan at its target with
  a cap of 10,000,000 USDC.
- Caps come from one block; pool liquidity moves (compare the pool USDC sides under Seam 1 at the latest block, read
  about 14,000 blocks earlier). Measure again at the deploy block (docs/deploy-mainnet.md).

#### The deployed caps with the pool pushed 1%

Test: `test_keeperCutPath_*` in `contracts/test/pools/DeployCaps.t.sol` (run as above with
`--match-test`). Same loan; then a sale just before moves the pool 1% under the oracle price, in the next block (the 60 s
TWAP still at the oracle; the fee module's 120 s mean tick not moved, so the pool fee carries the push in full). Tutela's
fee at its deploy value, 10 bps (the owner can only lower it). (Stand-in)

- The deployed cap fills on no stock (run at block 68,212,923, 2026-12-09, with an earlier form of the test that
  asserted the fill; the test now logs the uncut refusal and goes on to the keeper's path): all 8 refuse `Oversell`. The sale at the
  measured cap costs about 2.49%, at 80% of it about 2.0%; the push adds 1% and 0.28% to 0.62% of pool fee, over the
  2.5% band. On MSFTc and TSLAc the push alone takes most of the pool's USDC side (to 23,732 and 30,397).
- The keeper's size path still lands a protect on every stock, with no owner action (run at block 68,216,808,
  2026-12-09, with the keeper's earlier search: the uncut repay; on `Oversell` or `SaleShort` the largest passing size
  among half, a quarter, ... of it, not under the 5 USDC minimum repay; then 75%, 70%, 80% of that size, the first that
  passes. The table below is of that earlier search. The keeper now bisects, see the next table). `test_keeperCutPath_*`
  repeats `keeper.size()` step by step. Every try is a simulation (`eth_call`), so a refused size costs no gas.
  `scripts/keeper-mirror.test.sh` fails if the keeper's cut shares, halving rule or minimum repay no longer match the test.

| Stock | Pool fee after the push (ppm) | Size sent (USDC) | Share of the deployed cap | Simulated tries | Sale cost vs oracle | Health factor after (from 1.020) |
| --- | --- | --- | --- | --- | --- | --- |
| AAPLc | 6,038 | 25,687 | 18.75% | 4 | 1.91% | 1.025 |
| AMZNc | 5,768 | 79,125 | 18.75% | 4 | 1.93% | 1.040 |
| GOOGLc | 4,618 | 123,000 | 37.5% | 3 | 2.19% | 1.048 |
| METAc | 2,908 | 109,875 | 37.5% | 3 | 2.08% | 1.063 |
| MSFTc | 5,258 | 6,656 | 4.69% | 6 | 1.98% | 1.021 |
| NVDAc | 6,188 | 124,125 | 37.5% | 3 | 2.11% | 1.059 |
| TSLAc | 3,238 | 26,625 | 18.75% | 4 | 1.47% | 1.030 |
| SPCXc | 2,821 | 81,750 | 37.5% | 3 | 1.94% | 1.068 |

- Caps are upper bounds only. 75 minutes after the measurement (block 68,222,171, 2026-12-09), with each pool at the
  oracle price and the pool fee of that moment (158 ppm), the MSFTc and TSLAc deployed caps (142,000 each) no longer
  filled (`Oversell`, in the fee case below): pool liquidity moved, and both caps are set by the pool's USDC side. The
  keeper cuts the size, as above. The caps are not measured again at the deploy block (the owner can only lower a cap,
  so a cap set at a thin moment would be lost for good); `scripts/check-cut-path.sh` checks before signing that the
  keeper still finds a slice for MSFTc and TSLAc (docs/deploy-mainnet.md).
- The shares in that table are steps of the earlier search (a power of one half, times 75%); that search was coarse, so
  the size it sent could be well under the largest that would fill. The keeper now bisects instead (below).
- In a falling market these sizes, not the calm caps, are the honest size of one protect. MSFTc is thin under the push:
  about 6,656 USDC per protect, so a large MSFTc loan needs many protects, each within the window budget and cooldown.
- A cut call earns only the 0.1% share with no minimum tip (README, Keeper and tip).

#### The keeper's bisection under the same 1% push

Test: `test_keeperCutPath_*` in `contracts/test/pools/DeployCaps.t.sol` (via `scripts/check-cut-path.sh`, all 8 stocks, a
`FORK_LATEST=1` fork at block 68,409,638, 2026-12-10). `keeper.go size()` and its forge mirror (`KeeperSizeMirror.sol`) now
search for the largest passing size by bisection between the refused uncut repay and 0, by simulation (`eth_call`) only:
the middle of the two, never under the 5 USDC minimum repay, until the two ends are one minimum repay apart or 20 tries
have run (`MaxSizeTries`); then 75%, 70%, 80% of that size, the first that passes (at most 3 more calls, so at most 24
simulations with the first). Send and Replace come after `size()` returns. The same test runs the earlier coarse search on
the same fork state and asserts that the bisection sends at least its size. (Stand-in)

| Stock | Coarse size, same block (USDC) | Bisection size (USDC) | Share of the deployed cap | Simulated tries | Pool fee after the push (ppm) | Sale cost vs oracle | Health factor after (from 1.020) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AAPLc | 25,688 | 32,802 | 23.94% | 17 | 5,979 | 2.20% | 1.026 |
| AMZNc | 79,125 | 143,605 | 34.03% | 19 | 5,768 | 2.26% | 1.059 |
| GOOGLc | 123,000 | 127,636 | 38.91% | 19 | 4,618 | 2.23% | 1.049 |
| METAc | 109,875 | 128,532 | 43.87% | 18 | 2,908 | 2.19% | 1.071 |
| MSFTc | 6,656 | 7,150 | 5.04% | 17 | 5,207 | 2.25% | 1.021 |
| NVDAc | 124,125 | 135,995 | 41.09% | 19 | 6,188 | 2.20% | 1.063 |
| TSLAc | 13,312 | 20,986 | 14.78% | 17 | 3,207 | 1.49% | 1.028 |
| SPCXc | 81,750 | 118,519 | 54.37% | 18 | 2,848 | 2.05% | 1.093 |

- Every slice is at least the coarse slice of the same block, and every sale cost is inside the 2.5% band. The coarse
  sizes of AAPLc, AMZNc, GOOGLc, METAc, MSFTc, NVDAc and SPCXc equal the earlier table's; TSLAc's pool had moved (13,312
  against 26,625), so only its bisection size is new. The first run of this check (block 68,400,983) passed on six stocks
  and failed on SPCXc and TSLAc with an upstream "operation timed out" from the fork's node; those two did not run and
  were rerun in the full run above, not counted as passes.
- Time: one `previewProtect` plus one simulated protect on a fork took 460 ms on average and 3.5 s at worst (10 pairs,
  NVDAc). Twenty-four simulations at the worst time would take about 80 s, over the 60 s TWAP window, so `keeper.go`
  also stops the bisection after a wall time of 20 s (`SearchBudget`) and sends the best passing share found. At the
  mean time the bound of 24 calls takes about 11 s. (Stand-in)
- One protect goes out per cycle (the loan with the lowest health factor), so a cycle takes the loans in that order and
  sizes only until the first protect is ready: the other loans wait behind it and are sized in a later block. A long
  search on one loan cannot use up the cycle's time before the send (`TestCycle_manyCutPathLoans_oneCycleBound_stillSendsOne`).
- The share sent is 75% of the bisected largest, so a small move of the pool between the simulation and the mined send
  does not oversell it (the 70 to 80% margin is unchanged).

#### The deployed caps and the pool fee

Test: `test_deployedCapFee_*` in `contracts/test/pools/DeployCaps.t.sol`, run 2026-12-09 on a `FORK_LATEST=1` fork at
block 68,235,857 (as above, with `--match-test`). Same loan, pool at the oracle price. The pool fee is set the way
Aerodrome sets it: the factory's swap fee manager (pranked) calls `setCustomFee(pool, fee)` on the dynamic fee module.
A mock of the module's fee read is not enough: it changes what the guard reads, not the fee a sale pays (mocked 20,000
ppm, a 100 USDC sale paid 158). The test checks, at 20,000 ppm and at each stock's highest fill fee, that a 100 USDC sale
pays the fee set (as `ChargedFee.t.sol` measures it): it did on all 8 (20,000 set, 20,408 ppm of the net input paid, that
is 20,000 / 0.98). (Stand-in)

- At the module's maximum, 50,000 ppm (5%, every pool's `feeCap`), read and charged: all 8 refuse `FeeAtCeiling`, by design.
- At 24,999 ppm, the highest fee the guard accepts: all 8 refuse `Oversell` (the fee alone leaves no band).
- The highest pool fee (to 100 ppm) at which the deployed cap still fills, the first refused fee (`Oversell` on every
  stock), the sale cost against the oracle at that fee, and the pool's USDC side at this block and at the cap block
  68,199,639:

| Stock | Deployed cap | Highest fee that fills (ppm) | First refused (ppm) | Cost at that fee | Pool USDC side now | At the cap block |
| --- | --- | --- | --- | --- | --- | --- |
| AAPLc | 137,000 | 1,807 | 1,904 | 2.489% | 151,978 | 183,314 |
| AMZNc | 422,000 | 7,338 | 7,435 | 2.489% | 775,989 | 754,406 |
| GOOGLc | 328,000 | 10,443 | 10,540 | 2.484% | 605,328 | 600,805 |
| METAc | 293,000 | 6,076 | 6,173 | 2.483% | 505,104 | 608,074 |
| MSFTc | 142,000 | 21,894 | 21,991 | 2.489% | 218,033 | 178,442 |
| NVDAc | 331,000 | 12,773 | 12,870 | 2.496% | 547,478 | 474,746 |
| SPCXc | 218,000 | 12,093 | 12,190 | 2.490% | 459,177 | 458,079 |
| TSLAc | 142,000 | none: refused `Oversell` at the fee of now, 158 | 158 | n/a | 127,657 | 178,042 |

- TSLAc: the deployed cap is above the calm fill limit at this block; the keeper cuts the size.
- The pool fee and the price impact share the 2.5% band: at each stock's highest fill fee the sale costs about 2.49%.
  AAPLc is lowest (0.18%) because its pool's USDC side fell by about 31,000 since the cap block, so its cap takes most of
  the band from price impact. In a fall the fee rises; a deployed cap then fails sooner, and the keeper sends a smaller
  slice (the cut-path sizes above).

### The real token through the built guard (eth_simulateV1)

On the deploy build (runtime code keccak 0x73d47541...2077, after the guard change for a failed supply back through the
Giver), 2026-12-09, latest Base block 68,246,209: `forge build`, then
`GUARD_RPC_URL=<Base node> scripts/check-real-token.sh <borrower 1> <borrower 2>` gives PASS for both and exit 0: USDC debt
600.150742 to 595.150742 and 100.021390 to 95.021390, 5 NVDAc transfer logs each, the guard left with 0 USDC and 0 NVDAc,
transfer policy 5 authorizes the guard, and after the no-site guard-off call the allowance is 0 and protect is refused
`RepayBelowMinimum`. Run it again before signing (docs/deploy-mainnet.md, step 1b). PASS per borrower allows the debt to
fall by up to 2 units less than 5 USDC (Aave's repay rounding). The hash 0x73d47541...2077 is the hash of that worktree build. The code deployed on Base mainnet masks to 0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8, which differs from it only in the 32 bytes of the metadata hash (see the mask row under "Deploy and walking path").

The table below is the first run, on the build before that change (runtime code keccak 0xdc905e06...cbe6), read
2026-12-09 at latest Base block 68,185,227 (borrower 1) and 68,185,313 (borrower 2). The guard is the Foundry build of
this repository, deployed inside the
simulation with the real pools, a test fee recipient and owner, and caps of 1,000,000 USDC. Two real plain-wallet
borrowers with NVDAc collateral and USDC debt. Block 1: deploy; the borrower approves the Giver and the Taker
(`spoke.setUserPositionManager`) and gives the guard a Taker allowance of 1 NVDAc (`approveWithdraw`). Block 2: a rule
written into the guard's storage (trigger 10, target 20, NVDAc; slot 21 as in `fork.ArmGuard`, because a real
borrower's setup signature cannot be made), then `protect(borrower, false, 5 USDC)` from a separate caller. Block 3: the
no-site guard-off call, then protect again. The real NVDAc token runs on the node; no stand-in.

| Check | Borrower 1 | Borrower 2 |
| --- | --- | --- |
| Every call of blocks 1 and 2 succeeded | yes | yes |
| USDC debt | 600.142872 to 595.142872 | 100.020080 to 95.020080 |
| NVDAc supplied | 2.82869163 to 2.79096591 | 0.53841520 to 0.50065868 |
| Health factor (preview before, Aave after) | 2.4708 to 2.4856 | 2.3660 to 2.4528 |
| NVDAc transfer logs in the protect | 5: hub to the Taker and Taker to the guard, 0.03862320 each (the withdraw); guard to the pool 0.03772572 (the sale); guard to the Giver and Giver to the hub, 0.00089748 each (the unsold rest supplied back) | 5 |
| Fee and tip (a cut call of 5 USDC: the share, no minimum tip) | 0.005000 and 0.005000 USDC | same shape |
| Guard balance after (USDC, NVDAc) | 0, 0 | 0, 0 |
| PolicyRegistry `isAuthorized(5, guard)` | true | true |
| Guard off with no site: `approveWithdraw(spoke, 5, guard, 0)` on the Taker from the borrower, then `withdrawAllowance` reads 0 and protect reverts `RepayBelowMinimum(0, 5000000)` | yes | yes |

- Block 68,185,382: all 8 stock tokens have transfer policy 5 for the sender and the receiver (`policyId(TRANSFER_SENDER_POLICY())`, `policyId(TRANSFER_RECEIVER_POLICY())`), and the CL factory's `getPool(stock, USDC, 10)` returns the same 8 pools as under Pools. Pool USDC sides then: AAPLc 162,944; AMZNc 779,414; GOOGLc 620,506; METAc 609,379; MSFTc 144,124; NVDAc 544,178; TSLAc 129,985; SPCXc 364,887 (whole USDC).
- So the guard-off call on the region page and in README (Taker `approveWithdraw(spoke, reserveId, guard, 0)`) works on mainnet data with the real token: the allowance becomes 0 and protect is refused.
