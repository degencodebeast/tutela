# The sale floor uses the oracle and the TWAP, never the spot price

The floor is max(oracle price, TWAP) x (1 - band ceiling). The sale is an exact-output swap whose largest stock input is the need at the floor, so the pool's charged fee and the sale's price impact together can take at most the band ceiling of the market value; a worse fill reverts. The effective band is the band ceiling less the pool's charged fee, read live at each protect: the room left for price impact. When the fee reaches the ceiling, protect refuses before anything moves and waits until the fee falls. A push inside the protect transaction cannot move the TWAP, so a sandwich inside that transaction can take at most the band ceiling on one slice. Rules that read the pool's spot price, or switch between oracle and spot by oracle age, were rejected after an attack review: a spot push could lower the floor inside the same transaction, or a pushed-up spot could block protect.

## Consequences

After a sudden drop, protect waits until the TWAP catches up, about one TWAP window. A price pushed away from its 120-second mean raises the dynamic pool fee; a fee at the ceiling makes protect refuse and wait (it fails closed). The ceiling is the stated sandwich bound.

The floor is not attack-proof. Stated limits:

- A steady fall faster than about two bands per TWAP window keeps protect blocked for the whole fall.
- An attacker who holds the pool high for part of a TWAP window and then drops it can block protect for about one window, at real cost.
- A push-down held over several blocks moves the TWAP too [unverified: cost not measured].
- After an up-move with no oracle update, a sandwich can take up to the TWAP lag plus the band.

Source: the floor, band and TWAP tests and the measured TWAP window and band values in `FORK_FACTS.md`; the stated limits section of the README.

## Superseded part (2026-12-02)

The first version set the effective band to a base band plus the pool's charged fee, capped at the band ceiling. A later decision dropped the base band: the floor always sits the band ceiling under the reference price, and the effective band is the ceiling less the live fee.
