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
  it("has four steps in the design's order", () => {
    expect(view.steps).toHaveLength(4);
    expect(view.steps[0]).toBe("Open the contract on Basescan. Its code is published there, so anyone can read it.");
    expect(view.steps[2]).toBe("Step through our recorded test run.");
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
    expect(view.steps).toContain("Read what we can and can’t change, and the known limits.");
  });
  it("gives four known limits, with the numbers from the code", () => {
    expect(view.limits.map((l) => l.label)).toEqual(["Weekends", "Sudden drops", "Cost of selling", "Region block"]);
    const byLabel = Object.fromEntries(view.limits.map((l) => [l.label, l.text]));
    expect(byLabel["Weekends"]).toContain("25 hours old");
    expect(byLabel["Weekends"]).toContain("Sunday 20:00 ET, or later after a Monday holiday");
    // Exact: the 60 second price window gives about a minute after a single jump; the pool wait measured on the replay reaches 109 s (README measured numbers).
    expect(byLabel["Sudden drops"]).toBe(
      "After a sudden fall, the guard waits for prices to settle, about a minute after a single jump. In past falls, the longest wait was 105 seconds.",
    );
    expect(technicalDoc).toContain("109 s in total, longest single wait 105 s (AMZNc)");
    expect(byLabel["Cost of selling"]).toBe("The guard can lose up to 2.5% of the stock's value in a sale if another trader gets in first.");
    expect(byLabel["Region block"]).toBe("It covers this website only. Anyone can still use the contracts on Base.");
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
