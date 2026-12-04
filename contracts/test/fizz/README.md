# Guard math fuzz (Medusa)

`GuardMathFuzz.sol` is a Medusa target with no fork and no RPC. It holds copies of the guard's private policy math
from `contracts/src/TutelaGuard.sol`: `_tip`, `_cutTip`, `_isCut`, `_checkBudget`, `_repaidInWindow`, `_countRepay`,
`_repayLimit`, `_withdrawFor`, the budget part of `_plan`, and the tip, fee, repay and window constants.
The properties are inline asserts in its handlers and the `property_` views.

## Run

From the repository root, with Medusa 1.5.1 and crytic-compile 0.4.2:

```sh
medusa fuzz --config contracts/test/fizz/medusa.json --timeout 120 --workers 4
```

`medusa.json` runs 600 s by default. Fork mode is off and it reads no RPC variable. The corpus goes to
`fizz_data/corpus`, which git ignores.

## Keep the copies in step

`GuardMathCopies.t.sol` (part of `forge test`, no fork) pins a hash of each copied function's source text in the
guard, and checks each copied constant in both files. When it fails, update the copy in `GuardMathFuzz.sol`, rerun
Medusa, then update the pinned hash.
