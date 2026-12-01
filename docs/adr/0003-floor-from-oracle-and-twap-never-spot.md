# The sale floor uses the oracle and the TWAP, never the spot price

The floor is max(oracle price, TWAP) x (1 - effective band), and the effective band is the base band plus the pool's charged fee, capped at the band ceiling. A push inside the protect transaction cannot move the TWAP, so a sandwich inside that transaction can take at most the band ceiling on one slice. Rules that read the pool's spot price, or switch between oracle and spot by oracle age, were rejected after an attack review: a spot push could lower the floor inside the same transaction, or a pushed-up spot could block protect.

## Consequences

After a sudden drop, protect waits until the TWAP catches up, about one TWAP window. A dynamic pool fee can widen the band up to the ceiling, so the ceiling, not the base band, is the stated sandwich bound.

The floor is not attack-proof. Stated limits:

- A steady fall faster than about two bands per TWAP window keeps protect blocked for the whole fall.
- An attacker who holds the pool high for part of a TWAP window and then drops it can block protect for about one window, at real cost.
- A push-down held over several blocks moves the TWAP too [unverified: cost not measured].
- After an up-move with no oracle update, a sandwich can take up to the TWAP lag plus the band.

Source: the floor, band and TWAP tests and the measured TWAP window and band values in `FORK_FACTS.md`; the stated limits section of the README.
