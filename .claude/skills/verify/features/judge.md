# Judge page

## Sub-features

- `/judge`: the README's verify-it-yourself table (10 rows), the measured numbers under their labels ("market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured"; "Replay on a copy of Base"; "builder test"), and the weekday fact with its dates.
- Mainnet links (guard address, Basescan source, mainnet protect receipt): hidden until their value exists in the repository. A fork guard never links to Basescan.
- "Replay the drill": the recorded drill (`docs/drill/drill.json`) step by step, labelled with its fork block.

## How to get to it (user POV)

Open `/judge`, or press `Verify` in the page header. Press `Next step` to move through the drill.

## Driving it with Playwright

`web/e2e/judge.spec.ts`. Proof: 10 rows, each label, no Basescan link, every on-site link answers 200, five drill steps to the receipt. Screenshot: `logs/verify/judge-page.png`.

## Gotchas

- The table text comes from `docs/judge/judge.json`, generated from the README by `scripts/judge-data.mjs`. After a README table change, run the script; a unit test fails otherwise.
- File references in the table are plain paths until a public repository address exists.
