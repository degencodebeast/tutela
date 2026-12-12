# How a protect works

A protect is one call. A loan must be under its trigger for the call to run. Anyone can make the call. Tutela runs a keeper that makes it (see [The keeper](keeper.md)).

## The steps

1. The guard borrows USDC from Morpho Blue with a flash loan. Morpho Blue charges no flash-loan fee. The borrower does not pay the repay from the wallet.
2. The guard repays part of the loan on Aave with that USDC.
3. The guard withdraws a slice of the guarded stock from the loan. The slice size is set at the floor price.
4. The guard sells only the stock it needs, on one fixed Aerodrome pool for that stock. The sale is an exact-output swap. The swap itself enforces the floor.
5. The guard repays the flash loan from the sale. The flash loan is the repay amount only. The fee goes to the fee recipient and the tip goes to the caller, both as separate USDC transfers after the flash loan ends (`protect` in [contracts/src/TutelaGuard.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/src/TutelaGuard.sol), lines 402 to 404).
6. The guard supplies the unsold stock back into the loan, through Aave's Giver position manager.
7. The guard emits a receipt. It shows every amount, price and health factor before and after.

The guard holds no tokens after the call.

## If the resupply fails

The resupply runs inside a try/catch. If it reverts, the guard clears the Giver approval. It sends the unsold stock to the borrower's wallet instead. The repay still stands. This is the `restToWallet` path. The guard also takes this path up front when the stock reserve is frozen, because a frozen reserve refuses a new supply but still allows the repay.

If the transfer to the wallet also fails (for example a block list on the stock token), the whole protect reverts. Nothing moves and the loan stays as it was.

## What fixes the price

The floor is the higher of the oracle price and the 60-second pool average, less the band ceiling of 2.5%. The guard never uses the spot price.

| Value | Setting |
| --- | --- |
| Fee | 0.1% of the repay |
| Tip | 0.1% of the repay, at most 25 USDC, with a minimum tip of 0.10 USDC on a full-size call |
| Band ceiling | 2.5% of the slice sold |
| Price window (TWAP) | 60 seconds |
| Full cooldown | 15 minutes after a protect reaches the target |

Sources:
- Steps and values: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "How it works" and "Contract roles and parameters"; [GLOSSARY.md](https://github.com/degencodebeast/tutela/blob/main/GLOSSARY.md), "Protect" and "Floor".
- Flash loan: [ADR 1](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0001-morpho-flash-loan-funds-the-repay.md).
- Sale on one fixed pool: [ADR 2](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0002-exact-output-sale-on-one-fixed-pool.md).
- Floor: [ADR 3](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0003-floor-from-oracle-and-twap-never-spot.md).
- Resupply and `restToWallet`: [ADR 5](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0005-unsold-stock-goes-back-through-the-giver.md).
- Fee, tip and cooldown: [contracts/src/TutelaGuard.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/src/TutelaGuard.sol) and [docs/guard-limits.json](https://github.com/degencodebeast/tutela/blob/main/docs/guard-limits.json) (fee 10 bps, band ceiling 250 bps).
