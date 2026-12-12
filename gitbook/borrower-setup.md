# Borrower setup

A borrower sets up one rule for one loan. The rule lives in the guard contract.

## The rule

A rule has a trigger, a target, a guarded stock, and an on or off state. The guard also reads a guard limit (an allowance cap on Aave), which the borrower grants through Aave.

| Part | Bound |
| --- | --- |
| Trigger | Health factor from 1.12 to 1.35 |
| Target | At least 0.05 above the trigger, at most 1.60 |
| Guarded stock | The one stock the guard may withdraw and sell |
| Guard limit (allowance cap) | The most of the guarded stock the guard may withdraw, granted through Aave |

The default guard limit is all the guarded stock. The loan page offers a raise, which sets a higher limit with one permission and one transaction.

The page limit of 1.4 on borrow and withdraw is a page rule, not a contract rule.

Source: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Contract roles and parameters" and "Limits and risks"; [GLOSSARY.md](https://github.com/degencodebeast/tutela/blob/main/GLOSSARY.md), "Rule", "Allowance cap" and "Top-up".

## What the borrower signs

The borrower signs once, through Aave. The guard never holds borrow rights and holds no tokens after any call. Aave enforces the withdraw allowance and its own health rules. The guard enforces the trigger, target, caps, cooldown, floor, band and fee.

Source: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Contract roles and parameters".

## Revoke

Revoke is the standard way to turn the guard off. It takes one signature and one transaction.

- The borrower calls `revoke(permit, permitSignature)` on the guard.
- The `permit` is a Taker withdraw permit for amount 0, signed by the borrower.
- It sets the allowance to 0 and turns the rule off. After it, protect reverts with `RuleOff` for that borrower.
- The borrower's Giver and Taker approvals stay, because other apps can use them.

Source: [docs/keeper-deploy-note.md](https://github.com/degencodebeast/tutela/blob/main/docs/keeper-deploy-note.md), "Stops on the chain"; [GLOSSARY.md](https://github.com/degencodebeast/tutela/blob/main/GLOSSARY.md), "Revoke".

## The guard-off call, without the Tutela site

The borrower can switch the guard off from the wallet that holds the loan, for example on Basescan. The call is `approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount)` on Aave's TakerPositionManager.

- `spoke`: the Aave spoke for the stock market.
- `reserveId`: the reserve id of the guarded stock.
- `spender`: the guard address, `0x4542E059B49391e515977D17F1E1E17bEcF8E493` on Base mainnet.
- `amount`: `0`.

The allowance becomes 0 and every protect refuses. The rule stays on in the guard, so a status view must read the allowance too. Do not use `setUserPositionManager(Taker, false)` for this: other apps that use the Taker for the loan stop working too.

The spoke address and the TakerPositionManager address are in [contracts/script/DeployMainnet.s.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/script/DeployMainnet.s.sol) (`SPOKE`, `TAKER`). The reserve id of each stock is in [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Contract roles and parameters", and the call itself is in "Owner powers", under "Emergency guard off without the site". The call is fork-tested on a stand-in token: [contracts/test/TutelaGuardRefusals.t.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/test/TutelaGuardRefusals.t.sol), `test_guardOffWithNoSite_takerApproveWithdrawZero_protectIsRefused`.
