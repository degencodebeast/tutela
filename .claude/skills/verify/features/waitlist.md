# Waitlist section

## Sub-features

- A "Join the waitlist" section on the start page and below the result on `/health/<address>`: heading, one line, one button and a small line that says the form opens on Tally (`web/app/Waitlist.tsx`).
- The button is a plain link to the Tally form from `waitlistUrl` in the shared config: new tab, `rel="noopener noreferrer"`. No Tally script, frame or request from the site.
- Hidden when `waitlistUrl` is empty. Both committed config files keep it empty, so a normal verify run proves the section is absent.
- A bad value (not `https://tally.so/r/<letters and digits>`) stops the server at start (`web/lib/waitlistUrl.ts`, `web/lib/startCheck.ts`).
- Not on the region or Terms pages. The site block covers it like any page.

## How to get to it (user POV)

Open `/` or `/health/<address>` and scroll to the bottom. Press `Join the waitlist`.

## Driving it with Playwright

`web/e2e/waitlist.spec.ts`. With the committed empty link it expects no section. To see the section, run verify in a scratch copy of the checkout with a test link (for example `https://tally.so/r/test01`) written in that copy's `config/tutela.json`; never edit the committed file. Proof then: link attributes, no request to tally.so, the section below the margin line, screenshots `logs/waitlist-light.png` and `logs/waitlist-dark.png`.

## Gotchas

- The config is imported at build time, so the link changes only with a new build.
