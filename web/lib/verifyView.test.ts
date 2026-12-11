import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import mainnet from "../../config/deployments/mainnet.json";
import drill from "../../docs/drill/drill.json";
import { guardCompare } from "./guardCompare";
import { OWNER_POWERS } from "./limits";
import { technicalChecksHref, verifyView } from "./verifyView";
import { guardLimits } from "./termsConfig";

const root = path.join(import.meta.dirname, "..", "..");
const guardSol = readFileSync(path.join(root, "contracts/src/TutelaGuard.sol"), "utf8");
const BANNED = /guaranteed|\bsafe\b|safely|never liquidated|risk-free|\balways\b|\bnever\b/i;
const technicalDoc = readFileSync(path.join(root, "docs/technical-checks.md"), "utf8");
const view = verifyView(guardLimits());

describe("the Verify page data", () => {
  it("links the guard in the mainnet record to its verified source, and no other address", () => {
    expect(view.contract).toEqual({ address: mainnet.guard, href: `https://basescan.org/address/${mainnet.guard}#code` });
  });
  it("has four steps, the real rescue first", () => {
    expect(view.steps).toEqual([
      "See our real rescue on Basescan.",
      "Compare the same loan with and without Tutela.",
      "Step through a full test run.",
      "Read what we can change, and the known limits.",
    ]);
  });
  it("takes both health factors, the block and the date from the one recorded run", () => {
    const cmp = guardCompare();
    expect(view.compare).toEqual({
      forkLabel: cmp.forkLabel,
      block: cmp.block,
      date: cmp.date,
      without: { hf: "0.93", liquidated: true },
      with: { hf: "1.06", liquidated: false },
    });
  });
  it("states each owner power from the contract: three onlyOwner functions and the two step hand over", () => {
    expect(guardSol).toContain("function lowerSliceCap(uint256 reserveId, uint256 newCap) external onlyOwner");
    expect(guardSol).toContain("function lowerFee(uint256 newFeeBps) external onlyOwner");
    expect(guardSol).toContain("function setMinTip(uint256 newMinTip) external onlyOwner");
    expect(guardSol).toContain("Renounce leaves no owner");
    expect(guardSol).toContain("0 turns that stock off");
    expect(view.ownerCan).toEqual([
      "Lower the most Tutela may sell in one rescue. Setting it to 0 stops rescues for that stock.",
      "Lower our fee.",
      "Change the minimum tip, between 0.05 and 1 USDC.",
      "Hand control to someone else, or give it up for good.",
    ]);
    expect(OWNER_POWERS).toContain("lower the largest sale per protect, lower the fee, set the minimum tip between 0.05 and 1.00 USDC, and hand over or give up ownership");
  });
  it("states what the owner cannot do, the same list as the owner powers text", () => {
    expect(OWNER_POWERS).toContain("The owner cannot raise a sale limit or the fee, change a pool or the fee recipient, move funds or upgrade the contract.");
    expect(view.ownerCannot).toEqual([
      "Touch your money or your stock.",
      "Raise our fee.",
      "Raise a sale limit.",
      "Change where your stock is sold, or who gets our fee.",
      "Change the contract’s code.",
    ]);
  });
  it("gives four known limits, with the numbers from the code", () => {
    expect(view.limits.map((l) => l.label)).toEqual(["Weekends", "Sudden falls", "Selling costs", "Regions"]);
    const byLabel = Object.fromEntries(view.limits.map((l) => [l.label, l.text]));
    expect(byLabel["Weekends"]).toBe(
      "Stock prices stop updating. Once they’re 25 hours old, the guard stops too. It starts again when trading reopens, on Sunday at 20:00 ET or after a Monday holiday.",
    );
    // Exact: the 60 second price window gives about a minute after a single jump; the pool wait measured on the replay reaches 109 s (README measured numbers).
    expect(byLabel["Sudden falls"]).toBe(
      "The guard waits for prices to settle, about a minute after a single jump. In past falls, the longest wait was 105 seconds. Your loan can be liquidated while it waits.",
    );
    expect(technicalDoc).toContain("109 s in total, longest single wait 105 s (AMZNc)");
    expect(byLabel["Selling costs"]).toBe("A sale can lose up to 2.5% of the stock's value if another trader gets in first.");
    expect(byLabel["Regions"]).toBe("We block some regions on this site, but anyone can still use the contract on Base.");
  });
  it("changes the sale limit when the limits file changes", () => {
    const other = verifyView({ bandCeilingBps: 300, feeBps: 10, tipMaxBps: 200 });
    expect(other.limits[2]?.text).toContain("3%");
  });
  it("uses no banned word", () => {
    for (const line of [...view.steps, ...view.ownerCan, ...view.ownerCannot, ...view.limits.map((l) => l.text)]) expect(line).not.toMatch(BANNED);
  });
});

describe("the recorded test run", () => {
  it("is one fall of 15%: the oracle price of the fell step is 85% of the staged step", () => {
    const steps = drill.steps;
    const staged = BigInt(steps[0]?.oraclePrice ?? "0");
    const fell = BigInt(steps.find((s) => s.name === "fell")?.oraclePrice ?? "0");
    expect(Number(fell * 10000n / staged) / 10000).toBeCloseTo(0.85, 3);
    expect(steps.filter((s) => s.name === "fell")).toHaveLength(1);
  });
});

describe("the technical checks link", () => {
  it("is absent while the repository address is empty, and for a value that is not an https address", () => {
    expect(technicalChecksHref("")).toBeNull();
    expect(technicalChecksHref("http://example.test/a")).toBeNull();
    expect(technicalChecksHref("javascript:alert(1)")).toBeNull();
  });
  it("points to the document in the repository once the address is set", () => {
    expect(technicalChecksHref("https://example.test/o/r/")).toBe("https://example.test/o/r/blob/main/docs/technical-checks.md");
  });
});
