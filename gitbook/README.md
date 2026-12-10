# Tutela

Tutela is a guard for USDC loans against tokenized stocks on Aave V4 on Base.

When a loan falls under its trigger, anyone can call protect. The guard repays part of the loan with a flash loan. It sells a capped slice of one chosen stock above a price floor. It puts the unsold stock back into the loan. The borrower does not need to be online.

Tutela works from a plain wallet. The borrower signs once, through Aave. The borrower can switch the guard off with one wallet call.

Source: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), [GLOSSARY.md](https://github.com/degencodebeast/tutela/blob/main/GLOSSARY.md).

## Status

The guard contract and its tests are done on a local copy of Base. Nothing is on Base mainnet yet. Every mainnet row in these pages says "filled at mainnet deploy" until the deploy.

Source: the Status paragraph of [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md).

## Where to go next

- [How a protect works](how-protect-works.md): the steps of one protect call.
- [Borrower setup](borrower-setup.md): the rule, its bounds, and how to turn the guard off.
- [Limits and risks](limits-and-risks.md): what the guard cannot do.
- [Contracts](contracts.md): addresses and verified source.
- [The keeper](keeper.md): the program that calls protect, and how to stop it.
- [Verify it yourself](verify.md): checks you can run or open.

Source code: [github.com/degencodebeast/tutela](https://github.com/degencodebeast/tutela).
