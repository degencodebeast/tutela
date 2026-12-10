import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MARKET_LABEL, FORK_NUMBERS_LABEL, RECEIPT_LABEL, judgeView } from "./judgeView";
import { cellSegments, tableAfter } from "./readmeTable";

const repo = path.join(import.meta.dirname, "..", "..");
const readme = readFileSync(path.join(repo, "README.md"), "utf8");
const guard = "0x2222222222222222222222222222222222222222";
const tx = "0x" + "cd".repeat(32);
// The deployed guard and its deploy transaction are filled in the README, so the judge data holds them without any config value.
const deployedGuard = "0x4542E059B49391e515977D17F1E1E17bEcF8E493";
const deployTx = "0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949";

describe("judge page data", () => {
  it("has one verify row for each README row, in order", () => {
    const readmeRows = tableAfter(readme, "## Verify it yourself").rows;
    const view = judgeView({});
    expect(view.verify.length).toBe(readmeRows.length);
    expect(view.verify.length).toBe(10);
    view.verify.forEach((row, i) => expect(row.what).toBe(readmeRows[i]?.[0]));
  });
  it("keeps the two measured tables and the receipts the same as the README", () => {
    const view = judgeView({});
    expect(view.market.length).toBe(tableAfter(readme, "## Measured numbers").rows.length);
    expect(view.market.map((r) => r.number)).toContain("Worst reopen fall after a weekend, all 8 stocks");
    expect(view.fork.length).toBe(4);
    expect(view.receipts.length).toBe(tableAfter(readme, "### Mainnet transactions").rows.length);
  });
  it("carries the three labels the ticket words", () => {
    expect(MARKET_LABEL).toBe("market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured");
    expect(readme).toContain(`**${MARKET_LABEL}.**`);
    expect(FORK_NUMBERS_LABEL).toBe("Replay on a copy of Base");
    expect(RECEIPT_LABEL).toBe("builder test");
  });
  it("shows the demo order fact with its dates and no private path", () => {
    const fact = judgeView({}).weekdayFact;
    // One source: the same two spoken lines as beat 1 of the demo narration, never a second copy.
    const spoken = JSON.parse(readFileSync(path.join(repo, "docs", "demo", "narration.json"), "utf8")).beats[0].spoken as string[];
    expect(fact).toBe(`${spoken[1]} ${spoken[2]}`);
    expect(fact).toContain("All 47 Base liquidations from 2026-09-25 to 2026-11-20 fell on weekdays");
    expect(fact).not.toMatch(/[\/\\]|\.md\b/);
  });
  it("holds the deployed guard and its deploy transaction from the README, and adds the other mainnet links only when their values exist", () => {
    const none = judgeView({});
    const text = JSON.stringify(none);
    expect(text).toContain(`https://basescan.org/address/${deployedGuard}#code`);
    expect(text).toContain(`https://basescan.org/tx/${deployTx}`);
    // The first protect is not done: no other transaction link, and its rows still say so.
    expect([...text.matchAll(/basescan\.org\/tx\/(0x[0-9a-fA-F]+)/g)].every((m) => m[1] === deployTx)).toBe(true);
    expect(JSON.stringify(none.receipts[2])).toContain("filled at mainnet deploy");
    const set = judgeView({ guard, protectTx: tx });
    const first = JSON.stringify(set.verify[0]);
    expect(first).toContain(`https://basescan.org/address/${guard}#code`);
    expect(first).toContain(`https://basescan.org/address/${guard}`);
    expect(JSON.stringify(set.verify[9])).toContain(`https://basescan.org/tx/${tx}`);
    expect(JSON.stringify(set.receipts[2])).toContain(`https://basescan.org/tx/${tx}`);
  });
});

describe("the two-minute checks", () => {
  const rows = tableAfter(readme, "## Verify in 2 minutes").rows;
  it("has one quick row for each README row, replay first, source second, receipt third", () => {
    const view = judgeView({});
    expect(view.quick.length).toBe(rows.length);
    expect(view.quick.length).toBe(3);
    view.quick.forEach((row, i) => expect(row.check).toBe(rows[i]?.[0]));
    expect(view.quick[0]?.check).toContain("drill");
    expect(view.quick[1]?.check).toContain("source");
    expect(view.quick[2]?.check).toContain("receipt");
  });
  it("links the deployed guard's source from the README, and keeps the receipt row empty and labelled until its value exists", () => {
    const view = judgeView({});
    expect(JSON.stringify(view.quick[1]?.open)).toContain(`https://basescan.org/address/${deployedGuard}#code`);
    expect(JSON.stringify(view.quick[2]?.open)).toContain("filled at mainnet deploy");
    expect(JSON.stringify(view.quick[2])).not.toContain("basescan.org");
    expect(JSON.stringify(judgeView({ guard }).quick[2])).not.toContain("basescan.org");
  });
  it("links the source and the receipt only when their values exist", () => {
    const set = judgeView({ guard, protectTx: tx });
    expect(JSON.stringify(set.quick[1])).toContain(`https://basescan.org/address/${guard}#code`);
    expect(JSON.stringify(set.quick[2])).toContain(`https://basescan.org/tx/${tx}`);
    expect(JSON.stringify(set.quick[2])).toContain("builder test");
    expect(JSON.stringify(set.quick[0])).not.toContain("basescan.org");
  });
  it("gives each row what to open, what you should see and about how long", () => {
    for (const r of judgeView({}).quick) {
      expect(r.open.length).toBeGreaterThan(0);
      expect(r.see.length).toBeGreaterThan(0);
      expect(r.time).toMatch(/^about \d+ (second|minute)s?$/);
    }
  });
  it("sits above the verify table in the README and links to it", () => {
    const at = readme.indexOf("## Verify in 2 minutes");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(readme.indexOf("## Verify it yourself"));
    expect(at).toBeLessThan(readme.indexOf("## Contents"));
    expect(readme.slice(at, readme.indexOf("## Verify it yourself"))).toContain("(#verify-it-yourself)");
  });
});

describe("docs/judge/judge.json", () => {
  it("equals the README tables; run scripts/judge-data.mjs after a README change", () => {
    const json = JSON.parse(readFileSync(path.join(repo, "docs", "judge", "judge.json"), "utf8"));
    const segs = (rows: string[][]) => rows.map((r) => r.map(cellSegments));
    expect(json.repoUrl).toBe("https://github.com/degencodebeast/tutela");
    expect(json.quick).toEqual(segs(tableAfter(readme, "## Verify in 2 minutes").rows));
    expect(json.verify).toEqual(segs(tableAfter(readme, "## Verify it yourself").rows));
    expect(json.market).toEqual(segs(tableAfter(readme, "## Measured numbers").rows));
    expect(json.fork).toEqual(segs(tableAfter(readme.slice(readme.indexOf("Fork measurements.")), "Fork measurements.").rows));
    expect(json.receipts).toEqual(segs(tableAfter(readme, "### Mainnet transactions").rows));
  });
});
