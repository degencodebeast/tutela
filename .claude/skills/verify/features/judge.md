# Verify page (route /judge)

## Sub-features

- `/judge`: the short Verify page, in this order. The title "Check it yourself", four steps and the link "Read the contract on Basescan" (the guard in `config/deployments/mainnet.json`). Then six sections: "A real rescue on Base" (six steps, each with the link "See it on Basescan", named by its step for a screen reader, and no label); "The same loan, with and without Tutela" (0.93 liquidated, 1.06 still open, from one recorded run, each tagged "Replay on a copy of Base"); "Watch a test run"; "What a real liquidation cost" (sentences only, no field list, no address; the replay shows the loan below 1.15 a day earlier); "What we can and can’t change" (We can, We can’t); "Known limits" (Weekends, Sudden falls, Selling costs, Regions).
- "Watch a test run": the button "Replay the test run" opens the recorded drill (`docs/drill/drill.json`) step by step, labelled with its fork block. Below it, once a mainnet rescue exists, the link "See our real rescue on Base"; nothing before that.
- "Technical checks on GitHub": shown only when `GITHUB_URL` in `web/lib/landing.ts` is set. While the repository is private the block is hidden, so no dead link ships.
- The commands, hashes, test seams, measured numbers and mainnet transactions are in `docs/technical-checks.md`, not on the page.

## How to get to it (user POV)

Open `/judge`, or press `Verify` in the page header. Press `Replay the test run`, then `Next step` to move through the drill.

## Driving it with Playwright

`web/e2e/judge.spec.ts`. Proof: the six level 2 headings in their order, four steps, no table, only the guard, the liquidation and the six rescue steps as Basescan links, every on-site link answers 200, the replay button opens five steps to the receipt, no word split and nothing past the right edge at 390 and 1440 in light and dark. Screenshots: `logs/judge-page.png`, `logs/judge-390-light.png`, `logs/judge-390-dark.png`, `logs/judge-1440-light.png`, `logs/judge-1440-dark.png`.

## Gotchas

- The page text comes from `web/lib/verifyView.ts`. The hours, the wait and the sale limit come from `web/lib/limits.ts` and `docs/guard-limits.json`. A change to the technical checks document is checked by `web/lib/technicalChecks.test.ts`.
- The mainnet receipt link appears only when a mainnet run with a well-formed protect hash exists in `docs/demo/runs.json`.
