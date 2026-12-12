# Limits and risks

The guard cannot save every loan. This page states what it cannot do. Every limit is also on the Tutela site.

Source for the whole page: [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Limits and risks" and "Replay of past liquidations".

## The guard cannot save every loan

- A protect under health factor 1 is a race with liquidators. It works only if the repay, then the withdraw, leaves the health factor at or above 1.
- By the builder's count, the guard could have acted in 31 of 47 past liquidations on Aave V4's stock market on Base. In 16 it could not: 7 had no pool or too thin a pool, 6 fell below the floor in one move, and 3 came from the borrower's own action seconds earlier. This is an estimate read from mainnet history, not a forecast.
- If the capped slice cannot bring the loan back above health factor 1.0, the guard says "cannot act". It never sells below the floor to try.
- A fast price jump can skip past the floor. Then the guard does not sell, and the liquidation goes ahead.
- After a sudden drop, protect waits until the price average catches up, about one window after a single jump. The worst measured 5-minute fall of an Aave stock feed was 8.09% (GOOGLc), from [FORK_FACTS.md](https://github.com/degencodebeast/tutela/blob/main/FORK_FACTS.md).

## Caps

- Each stock has a slice cap: the largest repay one protect may make. The owner can only lower a cap, never raise it.
- All repays for one borrower in a 2-minute window add up to at most the stock's slice cap.
- The guard does not sell when the pool fee is 2.5% or more. In a very fast drop it can wait until the fee falls, and the loan can be liquidated in that time.
- A large loan sold in several slices can lose up to the 2.5% band ceiling on each slice.
- The keeper repeats protects, so a large loan needs more than one.

Caps at mainnet deploy: [FORK_FACTS.md](https://github.com/degencodebeast/tutela/blob/main/FORK_FACTS.md), "Deploy caps", and [contracts/script/DeployMainnet.s.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/script/DeployMainnet.s.sol). Pool caps come from one block, and pool liquidity moves.

## Price age: 25 hours

Aave's stock feeds pause when the market is closed. From the Friday close until the oldest feed passes 25 hours (usually on Saturday), protect can run with the floor as the only guard. After that, protect is refused until the reopen. Nothing here claims weekend protection beyond that.

The protect limit is `MAX_FEED_AGE`, 25 hours, in [contracts/src/CollateralChecks.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/src/CollateralChecks.sol). A feed older than that makes protect revert with `FeedTooOld`. The page has its own check for its weekend estimate (`MaxFeedAge` in [backend/internal/weekend/feed.go](https://github.com/degencodebeast/tutela/blob/main/backend/internal/weekend/feed.go)). Past that, the page shows "no weekend estimate for this stock". That page check is not the guard's.

## The dust rule

If a repay would leave less than the minimum repay (5 USDC) of debt, the guard repays the whole debt instead. It does this only when the whole debt fits the slice cap, the allowance and the stock supplied in the loan. Aave has no minimum debt that conflicts with this rule.

A loan with less than one minimum slice of the guarded stock (5 USDC of repay) counts as guard off. Protect refuses with `RepayBelowMinimum`.

Source: [contracts/src/TutelaGuard.sol](https://github.com/degencodebeast/tutela/blob/main/contracts/src/TutelaGuard.sol), the dust rule in `_plan`; [FORK_FACTS.md](https://github.com/degencodebeast/tutela/blob/main/FORK_FACTS.md), the dust rule row.

## Token and market risks

- The stock tokens are Coinbase B20 tokens. The issuer can pause transfers, block an address, mint, and change the share multiplier, with no timelock. If they pause or block the guard or the pool, protect reverts and the loan does not change.
- Circle can pause USDC and block addresses. If USDC blocks the fee address, protect stops until the owner sets the fee to zero for good.
- Dividends and splits change the multiplier, not the balance. The price feed and the multiplier must move together. Tutela cannot check this.
- The site blocks visitors in the United States and its territories and in OFAC-sanctioned countries. The block covers the site, not Base. A VPN gets around it.

## Owner powers

The owner can lower a slice cap (0 turns a stock off), lower the fee, change the minimum tip between 0.05 and 1.00 USDC, and hand over or give up ownership. The owner cannot raise a sale limit or the fee, change a pool or the fee recipient, move funds or upgrade the contract. See [README.md](https://github.com/degencodebeast/tutela/blob/main/README.md), "Owner powers".
