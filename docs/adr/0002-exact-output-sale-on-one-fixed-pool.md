# Exact-output sale on one fixed pool per stock

Protect sells the guarded stock on one fixed stock/USDC pool of the newer Aerodrome concentrated-liquidity factory (0x9CB220581b91b0C83223012FE69688b92aD07a76), as an exact-output swap for the USDC it needs, with the maximum stock input set from the floor price. The swap itself then enforces the floor, and the guard sells no more stock than it needs. An aggregator router and the older Slipstream factory were rejected: the router adds a moving route that a caller could influence, and the older factory has no pools for these stocks.

Source: the factory 0x9CB220581b91b0C83223012FE69688b92aD07a76 on Basescan; the exact-output swap test on all 8 pools and the factory check in `FORK_FACTS.md`.
