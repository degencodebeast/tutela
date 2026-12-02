# Region block

## Sub-features

- A visitor in the US or an OFAC-sanctioned place gets the static region page. Page routes answer 451. `/api` and `/_next` answer 403 with no body page (`web/proxy.ts`, `web/lib/siteBlock.ts`).
- `/region` and `/terms` stay open for a blocked visitor: status 200, plain HTML with inline CSS, no `<script` and no `_next/` asset, and no request besides the page itself (`web/lib/staticPages.ts`, `web/app/region/route.ts`).
- A missing, empty or unreadable country header on the host gets the region page with the text "We could not confirm your location". A UA visitor with no readable region gets "We could not confirm your region".
- Off the host, only `TUTELA_DEV_COUNTRY` sets the country. A forged `x-vercel-ip-country` header does not count (`/api/gate` shows it).

## How to get to it (user POV)

A blocked visitor opens any page, for example `/`, and sees the heading "Tutela is not available in your region" with a link to `Terms`. There is no way past it from the page.

## Driving it with Playwright

`web/e2e/site-block.spec.ts` and `web/e2e/gate.spec.ts`. The page path runs them with `TUTELA_DEV_COUNTRY=DE`, so the US cases skip there. `verify.sh` has its own step after the page path: it starts the built app again with `next start` only (no second build) and `TUTELA_DEV_COUNTRY=US`, and runs `site-block.spec.ts`. Handles: heading `Tutela is not available in your region`, link `Terms`, status codes 451, 403 and 200. Proof: every US case passes, none skips. Screenshots: `logs/verify/region-page.png` and `logs/verify/terms-page.png`.

The host-only cases (missing header, sanctioned places) need `VERCEL=1` and a header sent by the test. They are not part of the local run.

## Gotchas

- `TUTELA_DEV_COUNTRY` is read by the server at run time, so the same `.next` build serves both countries.
- The `/region` text still has a placeholder note about turning the guard off without this site. It is not a step to follow.
