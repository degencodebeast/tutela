# Unsold stock goes back into the loan through the Giver

The guard withdraws a little more stock than it sells, because it sizes the withdrawal at the floor price. The unsold rest is supplied back to the borrower's loan through Aave's Giver position manager in the same call, so the collateral keeps working. If supply on behalf fails, the rest goes to the borrower's wallet instead. Keeping the rest in the guard was rejected: the guard holds no tokens after any call.

## Consequences (2026-12-09)

The supply runs in a try/catch: on any revert the guard clears the Giver approval and sends the rest to the borrower's wallet, so the repay still stands. `previewProtect` does not refuse a frozen stock reserve, because protect still repays there; it returns `restToWallet`, and protect then sends the rest to the wallet without calling the Giver. The health factor after is then the plan's `healthFactorAfter`. A paused reserve is still refused.

If the transfer to the borrower's wallet also fails (for example a block list or a pause on the stock token), the whole protect reverts: nothing moves, the guard keeps no stock or USDC and leaves no approval open, and the loan stays as it was.

Source: the Giver supply-on-behalf test in `FORK_FACTS.md`; Aave's Giver position manager 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08 on Basescan.
