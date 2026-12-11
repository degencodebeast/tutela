# Limits and risks

**Tutela cannot save every loan.** These are the main limits.

## Not audited yet

No outside company has checked the contract yet. Start with a small loan.

## Sudden falls

A very fast fall can be too fast. The guard never sells below its minimum price, so it may not be able to act. After a sudden drop it also waits for its one-minute average price to catch up.

We looked at 47 past liquidations on Aave's stock market on Base. By our estimate, the guard could have acted in 31 of them. In 16 it could not. This looks at the past and is not a forecast.

## Weekends

Aave's stock prices pause when the market closes. The guard stops once the oldest price is 25 hours old, usually on Saturday. It starts again when trading reopens on Sunday at 20:00 ET, or later after a Monday holiday.

## Large loans

Each stock has a limit on how much one rescue may repay. A large loan may need several rescues, and each sale can cost up to 2.5%.

## Other risks

- The company behind a stock token can pause it or block an address. USDC can be paused too. A rescue may then fail.
- Very high trading fees can make the guard wait.
- If the keeper stops, someone else must run the rescue.

## What we can and can't change

| We can | We can't |
| --- | --- |
| Lower the most Tutela may sell in one rescue. Setting it to 0 stops rescues for that stock | Touch your money or your stock |
| Lower our fee | Raise our fee |
| Change the minimum tip, between 0.05 and 1 USDC | Raise a sale limit |
| Hand control to someone else, or give it up for good | Change where your stock is sold, or who gets our fee |
| | Change the contract's code |
