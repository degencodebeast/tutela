# Check it yourself

## Read the contract

The guard is live on Base, and its code is published on Basescan.

| What | Link |
| --- | --- |
| Guard contract | [0x4542E059B49391e515977D17F1E1E17bEcF8E493](https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code) |
| Transaction that created it | [0xab34a562...5c314949](https://basescan.org/tx/0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949) |

## Step through the test run

The [Verify page](https://usetutela.xyz/judge) has a recording of one loan going through a price fall on a copy of Base. No real money was used.

## Check a loan

Paste any Base wallet address on the [Check a loan page](https://usetutela.xyz/health). You do not need a wallet.

## A real rescue

We tested Tutela with our own loan of 1.27 USDC on December 11, 2026. We borrowed a little more on Aave to set off the rescue, and Tutela repaid the loan about 3 seconds later. No stock price fell.

| Step | What we did | Link |
| --- | --- | --- |
| Buy | Bought Nvidia stock tokens (NVDAc) with USDC | [See it](https://basescan.org/tx/0x6642d3eae72f786b8ab87a792a9b9cbd97f53e3d1e6f45dbd363e442e6f7c861) |
| Deposit | Deposited them on Aave | [See it](https://basescan.org/tx/0x68ab9513de2d1773020427f9dbf263b8b25f816f139fa3df6b4d3bd55081cc57) |
| Borrow | Borrowed 1.15 USDC | [See it](https://basescan.org/tx/0x6505186f8e0089508e55e9b48abb215bd214fbd1ad9c6623a3e5d54e84c7f50b) |
| Guard on | Turned on the guard: trigger 1.35, target 1.40 | [See it](https://basescan.org/tx/0x15986cfb022c152dd807287f7d05e5dd34198040e65716f04d4f329d7b6ebb7e) |
| Set off the rescue | Borrowed 0.12 USDC more, straight from Aave | [See it](https://basescan.org/tx/0xd97a24809287122c8c2bf4837fa394a4cd44fedcddc9811f630f585481c6fcd4) |
| Rescue | Tutela sold some NVDAc and repaid the full loan | [See it](https://basescan.org/tx/0x2b2569640d4e19a126fb6cf0843a0ebae4bbdda736f9e92f43962abfcfea529b) |

This was our own test. We never count it as a user.
