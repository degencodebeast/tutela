// Writes docs/judge/judge.json from the README tables. The judge page imports that file, because the page reads no file by path.
// web/lib/judgeView.test.ts fails when the file differs from the README, so run this after a README change.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cellSegments, tableAfter } from "../web/lib/readmeTable.ts";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const segs = (rows) => rows.map((r) => r.map(cellSegments));
const labelAfter = (marker) => {
  const line = readme.split("\n").find((l) => l.startsWith(marker));
  const m = line && /\*\*(.+?)\*\*/.exec(line);
  if (!m) throw new Error(`no label after ${marker}`);
  return m[1].replace(/\.$/, "");
};

const measured = tableAfter(readme, "## Measured numbers");
const afterFirst = readme.slice(readme.indexOf("Fork measurements."));
const fork = tableAfter(afterFirst, "Fork measurements.");
const outFile = new URL("../docs/judge/judge.json", import.meta.url);
// The public repository address is not in the README. An existing value stays through a regeneration.
const repoUrl = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")).repoUrl : undefined;
const data = {
  ...(repoUrl === undefined ? {} : { repoUrl }),
  quick: segs(tableAfter(readme, "## Verify in 2 minutes").rows),
  verify: segs(tableAfter(readme, "## Verify it yourself").rows),
  marketLabel: labelAfter("Market replay numbers."),
  market: segs(measured.rows),
  fork: segs(fork.rows),
  receipts: segs(tableAfter(readme, "### Mainnet transactions").rows),
};
writeFileSync(outFile, JSON.stringify(data, null, 2) + "\n");
