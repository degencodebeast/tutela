# The whole site is closed to closed regions, with two exempt pages

This supersedes the part of [0006](0006-us-eligibility-check-on-the-page-only.md) that blocked only borrow and new guard setup. The page host sets the visitor's country and region in request headers. The proxy trusts them only on that host and closes every route to the US and its territories, to CU, IR, KP and SY, to the Ukrainian regions 43, 40, 14 and 09, and to any visitor whose country, or region for UA, cannot be read. Pages get the region page, and `/api` and `/_next` routes get 403. Only the exact paths `/region` and `/terms` stay open, and both are plain HTML with no wallet code and no network calls.

What 0006 says about the contract still holds: the block covers the site, not the chain, and a page check does not stop a VPN. Closing only borrow and setup was rejected, because a closed visitor could still use the rest of the site and its API.

Source: the site block tests in `web/lib/siteBlock.test.ts` and `web/e2e/site-block.spec.ts`.
