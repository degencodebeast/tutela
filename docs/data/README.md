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
