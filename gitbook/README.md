# What Tutela is

**A circuit breaker for your stock loan.**

People can hold US stocks as tokens on Base and borrow USDC against them on Aave. If the stock price falls too far, a liquidator can repay the loan and take a piece of the stock at a discount.

Tutela steps in before that. When your loan gets close, it sells a small, limited amount of one stock you chose, repays part of the loan, and puts the unsold stock back. A small loan may be repaid in full. You do not need to be online.

## What makes it different

- **No spare cash needed.** Tutela uses a little of your stock, so you do not need USDC waiting in your wallet.
- **It works with a normal wallet.** You do not need a special smart wallet.
- **Your stock stays in your own Aave loan.** Tutela holds no tokens after it acts.
- **You can turn it off at any time.**

## Where it is today

| What | Status on December 11, 2026 |
| --- | --- |
| Guard contract | Live on Base, with its code published |
| Keeper, the helper that watches loans | Running |
| Real rescues | 1, on our own test loan. [See it](check-it-yourself.md#a-real-rescue) |
| Audit | Not audited yet, so start small |
| Website | [usetutela.xyz](https://usetutela.xyz) |

Tutela cannot save every loan. Please read [Limits and risks](limits-and-risks.md) before you use it.

The website is not available in the United States.
