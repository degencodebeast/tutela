# Pools and the fee recipient are fixed at deploy

The guard is not upgradable, and its owner cannot change a pool, raise a fee or cap, or move funds; the owner can only lower a slice cap or the fee and adjust the minimum tip inside hard bounds. Pools and the fee recipient are set at deploy. If a pool fails, we deploy a new guard, and users revoke and set up again. An owner who could swap pools was rejected, because a pool swap is the simplest way to steal through a sale.

Source: the owner-power tests and the verified guard source on Basescan (address in the README).
