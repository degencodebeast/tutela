# Set up a guard

You need a stock loan on Aave on Base. Start at [usetutela.xyz](https://usetutela.xyz/loan).

## Your rule

| Setting | What it means | Allowed values |
| --- | --- | --- |
| Trigger | The health factor where the guard may act | 1.12 to 1.35 |
| Target | Where the guard tries to bring your loan back to | At least 0.05 above the trigger, up to 1.60 |
| Guarded stock | The one stock the guard may sell | One stock in your loan |
| Guard limit | The most of that stock the guard may take out in total | You choose. You can raise it later |

## Stocks it works with

AAPLc, AMZNc, GOOGLc, METAc, MSFTc, NVDAc, TSLAc and SPCXc.

## Turn it off

Open your loan page and turn the guard off. You sign once and send one transaction. This sets the guard limit to zero, so the guard can no longer take out any stock.

You can also turn it off without the Tutela website. Use the wallet that holds the loan to call `approveWithdraw` on Aave's contract, for example on Basescan:

| Field | Value |
| --- | --- |
| Aave contract to open | `0x8481204E528735aF2F3391AD98f36E757A56D695` |
| `spoke` | `0x17905Db0e4A3514467539956c084180616AE7B8D` |
| `reserveId` | The number of your guarded stock, listed on the Tutela region page |
| `spender` | `0x4542E059B49391e515977D17F1E1E17bEcF8E493` |
| `amount` | `0` |
