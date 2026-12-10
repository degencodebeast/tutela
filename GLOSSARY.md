# Tutela

Tutela is a guard for USDC loans against tokenized stocks on Aave V4 on Base. When a loan falls under its trigger, anyone can call protect, and the guard repays part of the loan by selling a capped slice of one stock above a price floor.

## Loan

**Loan**:
A borrower's position on Aave V4's stock market on Base: stock tokens supplied as collateral, USDC borrowed.
_Avoid_: Position (alone), vault, account

**Health factor**:
Aave's number for how close a **Loan** is to liquidation; under 1, a liquidator can take part of the collateral at a discount.
_Avoid_: HF ratio, safety score

**Liquidation price**:
The price of one stock at which the **Loan**'s **Health factor** reaches 1, with the other collateral held fixed.
_Avoid_: Danger price

**Margin line**:
The fall in percent that a **Loan** survives if all its stock collateral falls together.
_Avoid_: Buffer, cushion

**Weekend line**:
A **Loan**'s **Health factor** at the weekend perp estimate of each stock, while Aave's stock prices are paused.
_Avoid_: Weekend price, Sunday price

## Rule

**Guard**:
The Tutela contract that holds a borrower's **Rule** and performs **Protect**.
_Avoid_: Bot, vault, agent

**Rule**:
A borrower's **Trigger**, **Target**, **Guarded stock** and on or off state, stored in the **Guard**.
_Avoid_: Policy, strategy, config

**Trigger**:
The **Health factor** under which **Protect** may run.
_Avoid_: Threshold, alert level

**Target**:
The **Health factor** that **Protect** aims for.
_Avoid_: Goal, safe level

**Guarded stock**:
The one stock the **Guard** may withdraw and sell for a **Loan**.
_Avoid_: Sell token, hedge asset

**Allowance cap**:
The most **Guarded stock** the **Guard** may withdraw in total, granted by the borrower through Aave. The site calls it the guard limit.
_Avoid_: Approval, budget

**Top-up**:
One permit and one transaction that raise the **Allowance cap**.
_Avoid_: Refill, re-approve

**Revoke**:
One signature and one transaction that set the **Allowance cap** to 0 and turn the **Rule** off.
_Avoid_: Unsubscribe, disable, guard off (as a term; "Turn guard off" is the button text)

## Protect

**Protect**:
One call that flash-borrows USDC, repays part of the **Loan**, withdraws a **Slice** of the **Guarded stock**, sells only what it needs above the **Floor**, and returns the rest.
_Avoid_: Rescue, deleverage, liquidation

**Repay to target**:
The repay that brings the **Loan** to its **Target**, counting the stock withdrawn.
_Avoid_: Ideal repay

**Slice**:
The stock withdrawn in one **Protect**.
_Avoid_: Chunk, tranche

**Slice cap**:
The largest repay one **Protect** may make for a given stock, set so that its **Slice** sells within the **Effective band**.
_Avoid_: Max size, sale limit

**Volume budget**:
The most a **Loan** may be repaid by **Protect** in one short window, from every caller together: the **Slice cap**. A **Protect** that would pass it is refused until the next window.
_Avoid_: Short cooldown, rate limit

**Full cooldown**:
The 15 minutes after a **Protect** that brings the **Health factor** to the **Target** or above, in which no **Protect** runs for that **Loan**.
_Avoid_: Lockout, pause

**Need**:
The USDC one **Protect** must raise: the repay plus the **Fee** plus the **Tip**.
_Avoid_: Proceeds, amount out

**Floor**:
The lowest price **Protect** accepts for the **Guarded stock**: the higher of the oracle price and the **TWAP**, less the band ceiling (2.5%).
_Avoid_: Minimum price, slippage limit

**TWAP**:
The pool's time-averaged price over the **TWAP window**.
_Avoid_: Average price, moving average

**TWAP window**:
The length of time the **TWAP** averages over.

**Effective band**:
The room the sale has for price impact: the band ceiling less the pool's charged fee, read live at each **Protect**. The **Floor** sits the band ceiling under the reference price, so the fee and the impact together never take more than the ceiling. A fee at or above the ceiling makes **Protect** refuse and wait.
_Avoid_: Slippage, tolerance, spread

**Fee**:
Tutela's share of each repay, paid to a recipient fixed at deploy.
_Avoid_: Commission, protocol cut

**Tip**:
A payment to the caller of **Protect**, inside fixed bounds, or zero on request.
_Avoid_: Bounty, reward, incentive

**Receipt**:
The public event of one **Protect**, with every amount, price and **Health factor** before and after.
_Avoid_: Log, report

**Setup estimate**:
The page's sentence, before a **Rule** exists, of what **Protect** would sell at the borrower's own **Trigger**. Always labelled "estimate"; the real **Protect** reads live prices.
_Avoid_: Quote, promise, simulation

**Wait**:
A normal pause of the **Guard**: the **Full cooldown** or a used **Volume budget**. The page says when the **Guard** can act again and never calls it stuck or an error.
_Avoid_: Stuck, error, outage

## Callers

**Keeper**:
A program that watches **Loans** and calls **Protect**; Tutela runs one, and anyone may run another.
_Avoid_: Bot, relayer, executor

**Stranger**:
Any caller of **Protect** that is not the borrower or the Tutela **Keeper**.
_Avoid_: Third party, outsider

## Labels

**Builder test**:
The label on a **Protect** made by the Tutela team; never counted as user activity.

**Replay on a copy of Base**:
The label on anything run on a fork of Base, not on mainnet.
_Avoid_: Simulation, testnet, demo mode
