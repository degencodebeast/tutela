import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MARKET_LABEL, FORK_NUMBERS_LABEL, RECEIPT_LABEL, judgeView } from "./judgeView";
import { cellSegments, tableAfter } from "./readmeTable";

const repo = path.join(import.meta.dirname, "..", "..");
const readme = readFileSync(path.join(repo, "README.md"), "utf8");
const guard = "0x2222222222222222222222222222222222222222";
const tx = "0x" + "cd".repeat(32);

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
  it("adds mainnet links to the rows only when the values exist", () => {
    const none = judgeView({});
    expect(JSON.stringify(none)).not.toContain("basescan.org");
    const set = judgeView({ guard, protectTx: tx });
    const first = JSON.stringify(set.verify[0]);
    expect(first).toContain(`https://basescan.org/address/${guard}#code`);
    expect(first).toContain(`https://basescan.org/address/${guard}`);
    expect(JSON.stringify(set.verify[9])).toContain(`https://basescan.org/tx/${tx}`);
    expect(JSON.stringify(set.receipts[2])).toContain(`https://basescan.org/tx/${tx}`);
  });
});

describe("docs/judge/judge.json", () => {
  it("equals the README tables; run scripts/judge-data.mjs after a README change", () => {
    const json = JSON.parse(readFileSync(path.join(repo, "docs", "judge", "judge.json"), "utf8"));
    const segs = (rows: string[][]) => rows.map((r) => r.map(cellSegments));
    expect(json.verify).toEqual(segs(tableAfter(readme, "## Verify it yourself").rows));
    expect(json.market).toEqual(segs(tableAfter(readme, "## Measured numbers").rows));
    expect(json.fork).toEqual(segs(tableAfter(readme.slice(readme.indexOf("Fork measurements.")), "Fork measurements.").rows));
    expect(json.receipts).toEqual(segs(tableAfter(readme, "### Mainnet transactions").rows));
  });
});
