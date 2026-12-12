import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import limitsFile from "../../docs/guard-limits.json";
import { HOW_IT_WORKS, OWNER_POWERS, knownLimits } from "./limits";
import { guardLimits } from "./termsConfig";

const root = path.join(import.meta.dirname, "..", "..");
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");
const guard = read("contracts/src/TutelaGuard.sol");
const checks = read("contracts/src/CollateralChecks.sol");
const readme = read("README.md");
const clock = read("backend/internal/weekend/clock.go");

const BANNED = /guaranteed|\bsafe\b|safely|never liquidated|risk-free|\balways\b|\bnever\b/i;

describe("How it works", () => {
  it("states what the contract does: anyone may call protect under the trigger, the floor, the put back, a receipt", () => {
    expect(HOW_IT_WORKS).toBe(
      "If your health factor falls below your trigger, the guard can step in. It sells some of your stock, repays part or all of your loan, and puts the unsold stock back. Anyone can start a rescue, and they earn the tip.",
    );
    expect(guard).toContain("anyone may call it for a loan whose rule is on and whose health factor is under the trigger");
    expect(guard).toContain("function _readFloor(");
    expect(HOW_IT_WORKS).toContain("puts the unsold stock back");
    expect(guard).toContain("_resupply(");
    const protect = guard.slice(guard.indexOf("function protect("), guard.indexOf("function previewProtect("));
    expect(HOW_IT_WORKS).toContain("they earn the tip");
    expect(protect).toContain("_emitReceipt(plan, healthFactorAfter)");
    expect(protect).toContain("morpho.flashLoan(");
  });
  it("uses no banned word", () => {
    expect(HOW_IT_WORKS).not.toMatch(BANNED);
  });
});

describe("Known limits", () => {
  const lines = knownLimits(guardLimits());
  it("has four lines and no banned word", () => {
    expect(lines).toHaveLength(4);
    for (const l of lines) expect(l).not.toMatch(BANNED);
  });
  it("weekend line: 25 hours from the contract, the Sunday 20:00 ET reopen from the feed calendar, the README statement", () => {
    expect(checks).toContain("MAX_FEED_AGE = 25 hours");
    expect(clock).toContain("pause from Friday 20:00 to Sunday 20:00");
    expect(checks).toContain("error FeedTooOld(");
    expect(readme).toContain("Once the oldest collateral feed passes 25 hours, `CollateralChecks.sol` refuses protect with `FeedTooOld`");
    expect(readme).toContain("until trading reopens on Sunday at 20:00 ET or after a Monday holiday.");
    // A full-day closure joins the weekend window with no gap, so after a Monday holiday the reopen is Monday 20:00 ET.
    expect(clock).toContain("A full-day closure D pauses the feed from 20:00 the evening before to 20:00 on D");
    expect(clock).toContain("so it joins a weekend window with no gap");
    expect(clock).toContain("if wd != time.Saturday && wd != time.Sunday && closures[d.Year()]");
    expect(lines[0]).toBe(
      "The guard stops when stock prices are more than 25 hours old, as on most weekends. It starts again when trading reopens, on Sunday at 20:00 ET or after a Monday holiday.",
    );
  });
  it("sudden drop line: the minute is the contract's 60 second price window", () => {
    expect(guard).toContain("uint32 public constant TWAP_WINDOW = 60;");
    expect(readme).toContain("After a sudden drop, protect waits until the 60-second price average catches up, about one window after a single jump.");
    expect(lines[1]).toBe("After a sudden price fall, the guard waits about a minute for prices to settle.");
  });
  it("band line: the ceiling is the number in docs/guard-limits.json and in the contract", () => {
    const bps = (limitsFile as Record<string, number>).bandCeilingBps!;
    expect(guard).toContain(`BAND_CEILING_BPS = ${bps};`);
    expect(readme).toContain(`${bps / 100}% of the slice sold`);
    expect(lines[2]).toBe(`The guard can lose up to ${bps / 100}% of the stock's value in a sale if another trader gets in first.`);
    expect(knownLimits({ bandCeilingBps: 300, feeBps: 10, tipMaxBps: 200 })[2]).toContain("up to 3% of the stock's value");
  });
  it("region line: the README statement that the block covers the site, not the chain", () => {
    expect(readme).toContain("The block covers the site, not the chain: the contracts stay open to anyone.");
    expect(lines[3]).toBe("We block some regions on this site. Anyone can still use the contracts on Base.");
  });
});

describe("Owner powers", () => {
  const ownerFunctions = (source: string): (string | undefined)[] =>
    [...source.matchAll(/function\s+(\w+)\s*\([^)]*\)[^{;]*\bonlyOwner\b/g)].map((m) => m[1]);
  const onlyOwner = ownerFunctions(guard);
  it("counts an onlyOwner function whose signature is split over lines", () => {
    const split = "function lowerThing(\n    uint256 a,\n    uint256 b\n) external\n    onlyOwner\n{";
    expect(ownerFunctions(split)).toEqual(["lowerThing"]);
  });
  it("the contract has exactly three owner functions, and the sentence names exactly their powers", () => {
    expect(onlyOwner).toEqual(["lowerFee", "lowerSliceCap", "setMinTip"]);
    expect(OWNER_POWERS).toContain("lower the largest sale per protect");
    expect(OWNER_POWERS).toContain("lower the fee");
    expect(OWNER_POWERS).toContain("minimum tip");
  });
  it("the minimum tip bounds are the contract's and the README's", () => {
    expect(guard).toContain("MIN_TIP_LOW = 0.05e6");
    expect(guard).toContain("MIN_TIP_HIGH = 1e6");
    expect(readme).toContain("| `setMinTip`, line 354 | Between 0.05 and 1.00 USDC |");
    expect(guard.split("\n")[353]).toContain("function setMinTip(");
    expect(OWNER_POWERS).toContain("between 0.05 and 1.00 USDC");
  });
  it("ownership is a two step transfer that the owner can give up", () => {
    expect(guard).toContain("contract TutelaGuard is Ownable2Step");
    expect(guard).toContain("Renounce leaves no owner");
    expect(OWNER_POWERS).toContain("hand over or give up ownership");
  });
  it("the cannot list is the README's", () => {
    expect(readme).toContain("The owner cannot raise a cap or the fee, change a pool or the fee recipient, move funds, or upgrade the contract.");
    expect(OWNER_POWERS).toContain("cannot raise a sale limit or the fee, change a pool or the fee recipient, move funds or upgrade the contract");
  });
  it("uses no banned word", () => {
    expect(OWNER_POWERS).not.toMatch(BANNED);
  });
});

describe("the README line on what the banner names under 1.0", () => {
  const line = readme.split("\n").find((l) => l.includes('When the guard says "cannot act" for a loan under 1.0')) ?? "";
  it("says the borrower cannot change the slice cap (only the owner can, with lowerSliceCap) and gives the banner's advice", () => {
    expect(line).not.toBe("");
    expect(guard).toContain("function lowerSliceCap(uint256 reserveId, uint256 newCap) external onlyOwner");
    expect(line).not.toMatch(/where you can change it|set at deploy/);
    expect(line).toContain("the slice cap, which you cannot change (only the guard's owner can, with `lowerSliceCap`), so repay part of the loan");
  });
  it("names the borrower's own fix for the guard limit and the stock deposited, as the banner does", () => {
    expect(line).toContain("the guard limit, so raise it");
    expect(line).toContain("the guarded stock deposited, so deposit more");
    expect(guard).toContain("function topUp(");
  });
});
