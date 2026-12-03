# Waitlist section

## Sub-features

- A "Join the waitlist" section on the start page and below the result on `/health/<address>`: heading, one line, one button and a small line that says the form opens on Tally (`web/app/Waitlist.tsx`).
- The button is a plain link to the Tally form from `waitlistUrl` in the shared config: new tab, `rel="noopener noreferrer"`. No Tally script, frame or request from the site.
- Hidden when `waitlistUrl` is empty. Both committed config files carry the Tally form link, so a normal verify run shows the section; an empty value in a scratch copy proves it is absent.
- A bad value (not `https://tally.so/r/<letters and digits>`) stops the server at start (`web/lib/waitlistUrl.ts`, `web/lib/startCheck.ts`).
- Not on the region or Terms pages. The site block covers it like any page.

## How to get to it (user POV)

Open `/` or `/health/<address>` and scroll to the bottom. Press `Join the waitlist`.

## Driving it with Playwright

`web/e2e/waitlist.spec.ts`. With the committed link it checks the section on `/` and on `/health/<address>`; with an empty link (a scratch copy) it expects no section and no "Join the waitlist" text. The run makes no request to tally.so.

To see the absent section, run verify in a scratch copy with an empty link. Do not edit the committed file:

1. From the checkout, `git worktree add --detach <scratch path> HEAD`. Note the path; later remove only that path (`git worktree remove --force <scratch path>`).
2. `rsync -a --exclude .git lib/ <scratch path>/lib/`, link `web/node_modules`, set the clone variables in SKILL.md ("Run from a clone or a scratch copy").
3. In the copy, change only `waitlistUrl` in `config/tutela.json`, for example to an empty string, or to another allowed link such as `https://tally.so/r/test01`. Check with `git diff --stat` in the copy: one file, one line.
4. Run `FORK_PORT=<your port> ./.claude/skills/verify/scripts/verify.sh` in the copy.

Proof: the link attributes (`href`, `target="_blank"`, `rel="noopener noreferrer"`), zero requests to tally.so, no iframe and no Tally script, the section below the margin line, screenshots `logs/verify/waitlist-light.png` and `logs/verify/waitlist-dark.png` (the start page's `logs/waitlist-start-dark.png` stays in `logs/`).

## Gotchas

- The config is imported at build time, so the link changes only with a new build.
