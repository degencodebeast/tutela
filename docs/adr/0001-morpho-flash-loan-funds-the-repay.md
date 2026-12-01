# A Morpho Blue flash loan funds the repay

Borrowers near liquidation rarely hold spare USDC, and the guard never pulls USDC from the wallet. So protect borrows the repay amount in the same transaction from Morpho Blue, which charges no flash-loan fee and held about $250M USDC on Base in December 2026, and repays it from the sale. Pulling wallet USDC with a USDC permit was rejected for v1: it adds a signature to setup and fails exactly when the wallet is empty.

Source: Morpho Blue on Base, 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb (Basescan); the flash-loan fork test results in `FORK_FACTS.md`.
