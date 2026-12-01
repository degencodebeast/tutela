# The US eligibility check is on the page only

The page blocks borrow and new guard setup by IP country, from a header our host sets, and fails closed for the US, its territories and unknown countries. The contract itself is open: anyone can call setup directly, and the stock token's on-chain policy is a blocklist that does not check eligibility. A keeper-side or contract-side country flag was rejected, because a chain address carries no country and a stranger could misuse such a flag. The README states the limit: a page check does not stop a VPN.

Superseded in part by [0007](0007-the-site-is-closed-to-closed-regions-not-only-borrow.md): the block now covers the whole site, not only borrow and setup.

Source: the US gate server tests; the stock token's policy registry 0x8453000000000000000000000000000000000002 on Basescan (policy 5 is a blocklist).
