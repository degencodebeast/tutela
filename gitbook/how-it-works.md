# How it works

**Health factor** is how far your loan is from liquidation. Below 1.00, it can be liquidated.

## Three steps

1. **Pick your trigger.** This is the health factor where Tutela may step in.
2. **Tutela watches.** A helper program called the keeper keeps checking your loan.
3. **Tutela steps in.** When your loan falls under your trigger, Tutela runs a rescue.

## What happens in a rescue

1. The guard borrows USDC for a moment. This is called a flash loan, and the lender charges no fee for it.
2. It repays part of your Aave loan, or all of a small one.
3. It takes out a limited amount of your chosen stock.
4. It sells what it needs, for no less than a minimum price.
5. It pays back the USDC it borrowed. It pays the fee and the tip.
6. It puts the unsold stock back into your loan.

All of this happens in one transaction. If a required step fails, everything is undone and your loan stays as it was.

If the unsold stock cannot go back into your loan, the guard sends it to your wallet.

Every rescue leaves a receipt that shows what was sold, what was repaid, and your health factor before and after.

## Who can run a rescue

Anyone. Tutela runs its own keeper, but the contract lets any person or program run a rescue when a loan needs it. Whoever runs it gets a small tip.
