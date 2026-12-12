import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import mainnet from "../../config/deployments/mainnet.json";
import forkFile from "../../config/tutela.json";
import narration from "../../docs/demo/narration.json";
import drill from "../../docs/drill/drill.json";
import { guardCompare } from "./guardCompare";
import { cellSegments, tableAfter } from "./readmeTable";

const repo = path.join(import.meta.dirname, "..", "..");
const read = (file: string): string => readFileSync(path.join(repo, file), "utf8");
const doc = read("docs/technical-checks.md");
const readme = read("README.md");
const deployTx = "0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949";

// The Verify page is short and plain. Every command, hash, test seam and measured number a judge could check before lives in this one
// document, so nothing was lost when the page lost its tables.
describe("docs/technical-checks.md", () => {
  it("holds the verify table: ten rows, with every command the old page held", () => {
    const rows = tableAfter(doc, "## Verify it yourself").rows;
    expect(rows.length).toBe(10);
    expect(rows.map((r) => r[0])).toEqual([
      "Guard address and verified source",
      "Deployed commit",
      "Bytecode hash of the build",
      "Check of the deployed code against the build",
      "Seam 1: contracts, on the fork",
      "Seam 2: server and keeper, on the fork",
      "Seam 3: the page, on the fork",
      "Every measured fact and its test",
      "Owner powers",
      "Mainnet receipts",
    ]);
    for (const cmd of ["forge test -j 1", "scripts/page-path.sh", "./scripts/test.sh", "git diff --stat e127037 HEAD", "check-deployed-code.sh", "cast keccak"]) {
      expect(doc).toContain(cmd);
    }
    expect(doc).toContain("0x2a5b18828ae766ebfaa8f54b98b11adf011be67e6da0caebe9869640820db4d8");
  });
  it("holds the three quick checks, each with what to open, what to see and how long", () => {
    const rows = tableAfter(doc, "## Verify in 2 minutes").rows;
    expect(rows.length).toBe(3);
    for (const r of rows) expect(r[3]).toMatch(/^about \d+ (second|minute)s?$/);
  });
  it("holds the guard in config/deployments/mainnet.json, its source link and its deploy transaction", () => {
    expect(doc).toContain(`https://basescan.org/address/${mainnet.guard}#code`);
    expect(doc).toContain(`https://basescan.org/tx/${deployTx}`);
    expect(doc).toContain(`block ${mainnet.deployBlock.toLocaleString("en-US")}`);
    // The first protect has not run: no other transaction link, and the rows say "not yet" in plain words.
    const hashes = [...doc.matchAll(/basescan\.org\/tx\/(0x[0-9a-fA-F]+)/g)].map((m) => m[1]);
    expect(hashes.every((h) => h === deployTx)).toBe(true);
    const txRows = tableAfter(doc, "## Mainnet transactions").rows;
    expect(txRows.length).toBe(4);
    expect(txRows[2]?.join(" ")).toContain("not yet");
    expect(doc).not.toContain("filled at mainnet deploy");
  });
  it("holds the two measured tables under their labels, the same numbers as before", () => {
    const market = tableAfter(doc, "## Measured numbers");
    expect(market.rows.length).toBe(4);
    expect(doc).toContain("**market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured.**");
    expect(market.rows.map((r) => r[0])).toContain("Worst reopen fall after a weekend, all 8 stocks");
    expect(market.rows[0]?.[1]).toBe("-2.62% (NVDA, 2026-11-09)");
    const fork = tableAfter(doc.slice(doc.indexOf("Fork measurements.")), "Fork measurements.");
    expect(fork.rows.length).toBe(4);
    expect(doc).toContain(`**measured on a fork at block ${forkFile.fork.blockNumber.toLocaleString("en-US")}**`);
    expect(doc).toContain("Pool caps come from one block. Pool liquidity moves.");
  });
  it("holds the with and without the guard numbers and the weekday fact from the one recorded run", () => {
    const cmp = guardCompare();
    const section = doc.slice(doc.indexOf("## The same price fall"), doc.indexOf("## Measured numbers"));
    expect(section).toContain(`block ${cmp.block.toLocaleString("en-US")}`);
    expect(section).toContain(cmp.date);
    expect(section).toContain(cmp.forkLabel);
    expect(section).toContain(`${cmp.withGuard.hf}`);
    expect(section).toContain(`${cmp.withoutGuard.hf}`);
    expect(section).toContain(cmp.limit);
    const spoken = narration.beats[0]?.spoken ?? [];
    expect(doc).toContain(`${spoken[1]} ${spoken[2]}`);
  });
  it("names the drill label and its block, as the page's replay does", () => {
    expect(doc).toContain(`recorded on a copy of Base (not real money) at block ${drill.pinnedForkBlock.toLocaleString("en-US")}`);
    expect(doc).toContain("builder test");
  });
  it("links only to files that exist, with no private name and no placeholder", () => {
    const links = [...doc.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1] ?? "");
    expect(links.length).toBeGreaterThan(5);
    for (const href of links) {
      if (/^https:\/\/\S+$/.test(href) || href.startsWith("#")) continue;
      expect(existsSync(path.join(repo, "docs", href.split("#")[0] ?? "")), href).toBe(true);
    }
    expect(doc).not.toMatch(/—|TBD|TODO|lorem/i);
    // Every table cell parses into plain segments (no stray markup).
    for (const r of tableAfter(doc, "## Verify it yourself").rows) for (const c of r) expect(cellSegments(c).length).toBeGreaterThan(0);
  });
});

describe("README after the move", () => {
  it("points to the technical checks and no longer holds the moved tables", () => {
    expect(readme).toContain("(docs/technical-checks.md)");
    for (const heading of ["## Verify in 2 minutes", "## Verify it yourself", "## Measured numbers", "### Mainnet transactions"]) {
      expect(readme).not.toContain(heading);
    }
    expect(readme).not.toContain("(#verify-it-yourself)");
    expect(readme).not.toContain("(#measured-numbers)");
    expect(readme).not.toContain("(#mainnet-transactions)");
  });
  it("has no row that says filled at", () => {
    expect(readme).not.toMatch(/filled (at|after)/);
  });
  it("keeps the sections other checks read", () => {
    for (const heading of ["## Owner powers", "## Limits and risks", "## Replay of past liquidations", "### Source verification"]) expect(readme).toContain(heading);
  });
});
