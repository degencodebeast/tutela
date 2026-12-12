# Check a loan page (/health)

## Sub-features

- Address entry at `/health`, and a link with the address at `/health/<address>`.
- Health factor, status word, rail, collateral and debt. With no debt the health factor reads `No debt`, with no status word and no rail.
- Each stock's liquidation price with the percent drop, or "no single-stock liquidation price".
- The margin line.
- The weekend line: a panel under the health panel while the stock feeds are paused (all 8 stocks, estimates, labels, health factor at the estimate). It has its own file: [Weekend line](weekend-line.md).
- The overnight gap panel below the health result: all 8 stocks, worst gap and date. It has its own file: [Overnight gap](overnight-gap.md).
- A "Your loan? Set up a guard" link to `/loan/<address>`. It shows only when a guard is deployed (`HealthResult.tsx`). The fork always has one.
- The address is shown short (`0x15d3...6A65`, full on hover). `Share` shows only where the browser can share or copy a link, and posts nothing; beside it, "Only share a loan that's yours."
- No loan: "This wallet has no stock loan on Aave yet." with a link `Borrow against your stock` when a guard is deployed. Bad input: "That is not a Base wallet address." plus the rule that it starts with 0x and has 40 more characters (`web/app/health/[address]/page.tsx`).

## How to get to it (user POV)

Open `/health`, type a loan address in `Wallet address`, press `Check a loan`. No wallet is needed.

## Driving it with Playwright

`web/e2e/health.spec.ts` (read project). The weekend panel is on this page too, but its spec, setup and handles are in [weekend-line.md](weekend-line.md). Run by `./.claude/skills/verify/scripts/verify.sh`. Handles: label `Wallet address`, button `Check a loan`, link `Your loan? Set up a guard`, `data-testid` `health-factor`, `status` (only with a guard on), `stock-row`, `liquidation-price`, `margin-line`, `collateral` and `debt`. Proof: health factor `1.10`, no status plate (the staged loan has no guard), one NVDAc row, margin line about `9.5%` (in the staged range), screenshot at `logs/verify/health-page.png`. The same file checks the 390 px fold rule (light and dark) and the focus ring.

## Gotchas

- The staged loan is one stock (NVDAc, stand-in token). The fork label is the visible sample-data tag.
- No share button or overnight gap yet; those belong to later tickets and are not drawn.
- The weekend panel needs the perp stub and a fixed clock; see [weekend-line.md](weekend-line.md).
