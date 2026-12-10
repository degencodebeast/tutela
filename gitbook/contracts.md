# Contracts

The guard is one contract, `TutelaGuard`. It is not upgradable.

## The guard

| Item | Value |
| --- | --- |
| Guard address | filled at mainnet deploy |
| Verified source on Basescan | filled at mainnet deploy |
| Verified source on Sourcify | filled at mainnet deploy |
| Deployed commit | filled at mainnet deploy |

Nothing here is on Base mainnet yet. A predicted address would be a guess, so none is given.

Source: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Verify it yourself" and "Source verification". Contract source: [contracts/src/TutelaGuard.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/src/TutelaGuard.sol).

## Contracts the guard uses

These are other parties' contracts on Base. They are named in the repository files shown.

| Contract | Address | Source file |
| --- | --- | --- |
| Aave TakerPositionManager | `0x8481204E528735aF2F3391AD98f36E757A56D695` | [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Stated limits" |
| Aave spoke for the stock market | `0x17905Db0e4A3514467539956c084180616AE7B8D` | [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Stated limits" |
| Aave Giver position manager | `0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08` | [ADR 5](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0005-unsold-stock-goes-back-through-the-giver.md) |
| Morpho Blue (flash loan) | `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb` | [ADR 1](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0001-morpho-flash-loan-funds-the-repay.md) |
| Aerodrome pool factory (newer concentrated-liquidity factory) | `0x9CB220581b91b0C83223012FE69688b92aD07a76` | [ADR 2](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0002-exact-output-sale-on-one-fixed-pool.md) |

## Fixed at deploy

The pools and the fee recipient are fixed at deploy. The owner cannot change them. If a pool fails, the guard is redeployed. Users then revoke the old guard and set up again.

Source: [ADR 4](https://github.com/degencodebeast/tutela/blob/main/docs/adr/0004-pools-and-fee-recipient-fixed-at-deploy.md); [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Owner powers".

## How the deploy is checked

After the deploy, `scripts/check-guard.sh` compares the deployed code with the build and reads each constructor value back. The steps are in [docs/deploy-mainnet.md](https://github.com/degencodebeast/tutela/blob/main/docs/deploy-mainnet.md), step 4. The caps used at deploy are in [FORK_FACTS.md](https://github.com/degencodebeast/tutela/blob/main/FORK_FACTS.md), "Deploy caps".
