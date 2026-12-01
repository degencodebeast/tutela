# Unsold stock goes back into the loan through the Giver

The guard withdraws a little more stock than it sells, because it sizes the withdrawal at the floor price. The unsold rest is supplied back to the borrower's loan through Aave's Giver position manager in the same call, so the collateral keeps working. If supply on behalf fails, the rest goes to the borrower's wallet instead. Keeping the rest in the guard was rejected: the guard holds no tokens after any call.

Source: the Giver supply-on-behalf test in `FORK_FACTS.md`; Aave's Giver position manager 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08 on Basescan.
