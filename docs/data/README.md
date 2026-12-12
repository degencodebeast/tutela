# Liquidation replay data

`liquidation-replay.csv` has one row for each of the 47 liquidations on Aave V4's Coinbase Stocks spoke on Base, from block 51,478,830 to block 61,764,831 (2026-09-25 to 2026-11-20). It is a replay of past prices, not a forecast. None of these loans used Tutela.

Measured on Base:

- `time_utc`: the time of the liquidation, to the minute.
- `stock`: the collateral stock the liquidator took.
- `debt_repaid_usd`: the debt the liquidator repaid, in USD.
- `first_under_1_15`: how long before the liquidation the loan was already under a 1.15 trigger, at the earliest sample checked (for example `1 day`, `1 h`, `1 block`).

Replay estimates:

- `bonus_lost_usd`: the stock the loan lost above the debt repaid, in USD.
- `bonus_pct`: `bonus_lost_usd` divided by `debt_repaid_usd`, as a percent with 2 decimals.
- `guard_cost_usd`: the estimated cost of a Tutela protect of the same repay at the block before the liquidation (fee, tip and the sale's cost on the stock's pool).
- `guard_worst_case_usd`: the same cost if the sale lost the full 2.5% band ceiling.
- `class`: what the replay found.
  - `could act`: the guard could have stepped in.
  - `under floor`: the price fell below the floor in one jump.
  - `no pool`: the liquidation came before the stock's Aerodrome pool existed.
  - `quote failed`: the pool could not deliver the USDC needed.
  - `no window`: the borrower's own borrow or withdraw came seconds before the liquidation.

An empty cell means the replay has no value for that row. Money values are rounded to the cent, so sums over the rows can differ by a few cents from sums of unrounded values.

`scripts/check-claims.sh` reads this file and checks the README's replay numbers against it.

## Summary figures

These are summary figures from read-only reads of Base mainnet over the same 47 liquidations (blocks 51,478,830 to 61,764,831). The per-liquidation values are not in this folder, so no script here recomputes them.

- Borrowers: the 47 liquidations hit 40 borrowers; 5 were liquidated more than once. Read 2026-11-24 from the spoke's `LiquidationCall` logs; `scripts/count-liquidations.sh` recounts it. Confirmed by running scripts/count-liquidations.sh on 2026-12-13 (47 events, 40 borrowers, 2026-09-25..2026-11-20).
- Wallet USDC: in 27 of the 47, the borrower's wallet held under $1 of USDC at the block before the liquidation, and the median was $0.39. Read 2026-11-25 with USDC `balanceOf` at the block before each liquidation; only USDC in the wallet counts, not other stablecoins or USDC supplied elsewhere.
- Time under health factor 1.10: in 44 of the 47, the loan's last drop under 1.10 came within the 7 days before the liquidation, and for those 44 the median time under 1.10 before the liquidation was about 37 hours. The other 3 were under 1.10 for the whole 7 days. Read 2026-11-24 with Aave's `getUserAccountData` once an hour over the 7 days before each liquidation, then a block-level search for the start of the last stretch under 1.10.
