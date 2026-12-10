# Tutela

Tutela is a guard for USDC loans against tokenized stocks on Aave V4 on Base.

When a loan falls under its trigger, anyone can call protect. The guard repays part of the loan with a flash loan. It sells a capped slice of one chosen stock above a price floor. It puts the unsold stock back into the loan. The borrower does not need to be online.

Tutela works from a plain wallet. The borrower signs once, through Aave. The borrower can switch the guard off with one wallet call.

Source: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), [GLOSSARY.md](https://github.com/degencodebeast/tutela/blob/main/GLOSSARY.md).

## Status

The guard contract is deployed on Base mainnet at `0x4542E059B49391e515977D17F1E1E17bEcF8E493`. The deployed code passed the check against the build. No loan is set up on it, no protect has run and the keeper does not run on mainnet. A mainnet row that needs one of those says "filled at mainnet deploy".

Source: the Status paragraph of [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md).

## Where to go next

- [How a protect works](how-protect-works.md): the steps of one protect call.
- [Borrower setup](borrower-setup.md): the rule, its bounds, and how to turn the guard off.
- [Limits and risks](limits-and-risks.md): what the guard cannot do.
- [Contracts](contracts.md): addresses and verified source.
- [The keeper](keeper.md): the program that calls protect, and how to stop it.
- [Verify it yourself](verify.md): checks you can run or open.

Source code: [github.com/degencodebeast/tutela](https://github.com/degencodebeast/tutela).
