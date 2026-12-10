# Terms

## Sub-features

- `/terms`: a static page with the guard limits (up to 2.5% below the market price, fees of at most 0.1% of the amount repaid, plus a tip of at most 2% of the amount repaid to whoever runs protect, from `docs/guard-limits.json`) and a Basescan link to the contracts.
- Plain statements: not insurance, no guarantee, unaudited contracts, the guard can fail to act, you can turn it off at any time.
- Open to blocked visitors: status 200, no script, no build asset (`web/lib/staticPages.ts`, `web/app/terms/route.ts`).

## How to get to it (user POV)

Press `Terms` on the region page, or open `/terms`. `Home` goes to `/` (a US visitor lands on the region page again).

## Driving it with Playwright

`web/e2e/site-block.spec.ts`, run by the region step of `./.claude/skills/verify/scripts/verify.sh` with `TUTELA_DEV_COUNTRY=US`. Proof: `/terms` returns 200, the HTML has no `<script` and no `_next/`, the text holds "not insurance" and the three limit numbers, and the browser makes no request besides the page. Screenshot: `logs/verify/terms-page.png`.

## Gotchas

- The limits come from one shared file. If `docs/guard-limits.json` changes, the page text changes with it.
