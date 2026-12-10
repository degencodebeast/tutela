# Limits and risks

**Tutela cannot save every loan.** These are the main limits.

## Sudden falls

A very fast fall can be too fast. The guard never sells below its minimum price, so it may not be able to act. After a sudden drop it also waits for its one-minute average price to catch up.

We looked at 47 past liquidations on Aave's stock market on Base. By our estimate, the guard could have acted in 31 of them. In 16 it could not. This looks at the past and is not a forecast.

## Weekends

Aave's stock prices pause when the market closes. The guard stops once the oldest price is 25 hours old, usually on Saturday. It starts again when trading reopens on Sunday at 20:00 ET, or later after a Monday holiday.

## Large loans

Each stock has a limit on how much one protect may repay. A large loan may need several protects, and each sale can cost up to 2.5%.

## Other risks

- The company behind a stock token can pause it or block an address. USDC can be paused too. A protect may then fail.
- Very high trading fees can make the guard wait.
- If the keeper stops, someone else must run the protect.

## What the Tutela owner can do

| The owner can | The owner can't |
| --- | --- |
| Lower a sale limit, or turn a stock off | Raise a sale limit |
| Lower the fee | Raise the fee |
| Change the smallest tip, from 0.05 to 1.00 USDC | Change where stock is sold or who gets the fee |
| Hand over or give up ownership | Move your stock or change the contract's code |
