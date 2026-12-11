import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import drill from "../../docs/drill/drill.json";
import { drillView } from "./drillView";

const repo = path.join(import.meta.dirname, "..", "..");

/** The recorded wad, cut (never rounded) to four decimals, written here without the page's own helper. */
const cut4 = (wad: string) => {
  const w = BigInt(wad);
  const whole = w / 10n ** 18n;
  const frac = ((w % 10n ** 18n) / 10n ** 14n).toString().padStart(4, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
};

describe("drill replay view", () => {
  it("lists the recorded steps in order with their block, health factor and stock price", () => {
    const v = drillView({});
    expect(v.steps.map((s) => s.name)).toEqual(["staged", "rule set on the page", "fell", "settled", "protected"]);
    expect(v.steps.map((s) => s.block)).toEqual([62300099, 62300111, 62300220, 62300233, 62300239]);
    expect(v.steps.map((s) => s.healthFactor)).toEqual(["1.30", "1.30", "1.1049", "1.1049", "1.2566"]);
    expect(v.steps.map((s) => s.oraclePrice)).toEqual(["149.91", "149.91", "127.42", "127.42", "127.42"]);
  });
  it("every shown health factor is the recorded value, cut to four decimals", () => {
    const v = drillView({});
    drill.steps.forEach((s, i) => expect(v.steps[i]?.healthFactor).toBe(cut4(s.healthFactor)));
  });
  it("labels the recording in plain words and never calls it mainnet", () => {
    const v = drillView({});
    expect(v.label).toBe("Recorded on a copy of Base. No real money.");
    expect(v.forkBlock).toBe("62,300,000");
  });
  it("gives each recorded step a plain title, and never the recorded word 'staged'", () => {
    const v = drillView({});
    expect(v.steps.map((s) => s.title)).toEqual(["Loan open", "Guard on", "Price falls", "Price settled", "Tutela steps in"]);
    expect(v.steps.map((s) => s.title).join(" ")).not.toContain("staged");
  });
  it("keeps the recorded name for a step it has no plain title for, never a made-up one", () => {
    const v = drillView({}, { ...drill, steps: [...drill.steps, { ...drill.steps[0]!, name: "later" }] } as typeof drill);
    expect(v.steps[5]?.title).toBe("later");
  });
  it("places the plate and the rail from the recorded trigger 1.15 and target 1.25", () => {
    const v = drillView({});
    expect(v.rule).toMatchObject({ trigger: drill.trigger, target: drill.target });
    expect(v.steps.map((s) => s.status.word)).toEqual(["Healthy", "Healthy", "Under trigger", "Under trigger", "Healthy"]);
    expect(v.rule.triggerPercent).toBeCloseTo(25, 5);
    expect(v.rule.targetPercent).toBeCloseTo((0.25 / 0.6) * 100, 5);
    const hf = drill.steps.map((s) => Number(BigInt(s.healthFactor) / 10n ** 10n) / 1e8);
    v.steps.forEach((s, i) => expect(s.railPercent).toBeCloseTo(((hf[i]! - 1) / 0.6) * 100, 3));
  });
  it("shows a near-trigger plate only for a recorded health factor between the trigger and the target", () => {
    const rec = { ...drill, steps: drill.steps.map((s, i) => (i === 1 ? { ...s, healthFactor: "1200000000000000000" } : s)) } as typeof drill;
    expect(drillView({}, rec).steps[1]?.status).toEqual({ key: "near", word: "Near trigger" });
  });
  it("shows the guard switch off at the recorded 'guard off' step, and on after the rule is set", () => {
    const v = drillView({});
    expect(drill.steps[0]?.note).toContain("guard off");
    expect(v.steps.map((s) => s.guard)).toEqual(["off", "on", "on", "on", "on"]);
  });
  it("derives the switch from the recording: off until the rule-set step, on from it, whatever the order", () => {
    const [staged, ruleSet, fell, settled, protectedStep] = drill.steps as [(typeof drill.steps)[number], (typeof drill.steps)[number], (typeof drill.steps)[number], (typeof drill.steps)[number], (typeof drill.steps)[number]];
    const reordered = { ...drill, steps: [staged, fell, ruleSet, settled, protectedStep] } as typeof drill;
    expect(drillView({}, reordered).steps.map((x) => x.guard)).toEqual(["off", "off", "on", "on", "on"]);
    const none = { ...drill, steps: [staged, fell, settled] } as typeof drill;
    expect(drillView({}, none).steps.map((x) => x.guard)).toEqual(["off", "off", "off"]);
  });
  it("draws the price line from the five recorded prices only, with no trigger line", () => {
    const v = drillView({});
    expect(v.chart.points).toHaveLength(5);
    const ys = v.chart.points.map((p) => p.y);
    expect(ys[0]).toBe(ys[1]);
    expect(ys[2]).toBe(ys[3]);
    expect(ys[3]).toBe(ys[4]);
    expect(new Set(ys).size).toBe(2);
    expect(ys[2]!).toBeGreaterThan(ys[0]!);
    expect(v.chart.points.map((p) => p.x)).toEqual([0, 25, 50, 75, 100]);
    expect(Object.keys(v.chart)).toEqual(["points"]);
    expect(JSON.stringify(v)).not.toMatch(/triggerPrice|yourTrigger/);
  });
  it("gives the receipt fields of the recorded protect", () => {
    const v = drillView({});
    expect(v.receipt).toContainEqual({ label: "Repaid", value: "220.59 USDC" });
    expect(v.receipt).toContainEqual({ label: "USDC from the sale", value: "221.03 USDC" });
    expect(v.receipt).toContainEqual({ label: "Fee", value: "0.22 USDC" });
    expect(v.receipt).toContainEqual({ label: "Tip", value: "0.22 USDC" });
    expect(v.receiptHf).toEqual({ before: "1.1049", after: "1.2566" });
    expect(v.receiptHf.after).toBe(v.steps[4]?.healthFactor);
  });
  it("gives the full receipt, each field from the recording, with distinct values", () => {
    const rows = Object.fromEntries(drillView({}).fullReceipt.map((r) => [r.label, r.value]));
    expect(rows["Borrower"]).toBe(drill.protect.receipt.borrower);
    expect(rows["Run by"]).toBe(drill.protect.receipt.caller);
    expect(rows["Stock"]).toBe(drill.stock);
    expect(rows["Repaid"]).toBe("220.59651 USDC");
    expect(rows["Stock taken from the loan"]).toBe("1.778718 NVDAc");
    expect(rows["Stock sold"]).toBe("1.734824 NVDAc");
    expect(rows["Stock put back"]).toBe("0.043894 NVDAc");
    expect(rows["USDC from the sale"]).toBe("221.037702 USDC");
    expect(rows["Aave price"]).toBe("127.4442 USDC per NVDAc");
    expect(rows["Average pool price"]).toBe("127.4543 USDC per NVDAc");
    expect(rows["Minimum sale price"]).toBe("124.2679 USDC per NVDAc");
    expect(rows["Fee"]).toBe("0.220596 USDC");
    expect(rows["Tip"]).toBe("0.220596 USDC");
    expect(rows["Health factor before"]).toBe("1.1049");
    expect(rows["Health factor after"]).toBe("1.2566");
  });
  it("reads the stock's 8 decimals from the stand-in token the copy of Base uses", () => {
    expect(readFileSync(path.join(repo, "contracts", "src", "fork", "StandInStockToken.sol"), "utf8")).toContain("decimals = 8");
  });
  it("hides the mainnet receipt link until its value exists", () => {
    expect(drillView({}).mainnetReceipt).toBeNull();
    const tx = "0x" + "ef".repeat(32);
    expect(drillView({ protectTx: tx }).mainnetReceipt).toEqual({ hash: tx, href: `https://basescan.org/tx/${tx}` });
  });
  it("never shows 0.93 or 1.06 inside the replay: they belong to another recorded run", () => {
    const v = drillView({});
    const shown = JSON.stringify({ ...v, mainnetReceipt: null });
    expect(shown).not.toContain("0.93");
    expect(shown).not.toContain("1.06");
    expect(Object.keys(v)).not.toContain("secondRun");
  });
  it("says the refused check of the 'settled' step in plain words, never the raw error", () => {
    const v = drillView({});
    expect(drill.steps[3]?.note).toContain("FeeAtCeiling(reserveId=5, feePpm=44900)");
    expect(v.steps[3]?.note).toBe("The price just fell, and the trading fee is too high. The guard waits.");
    expect(JSON.stringify(v)).not.toMatch(/FeeAtCeiling|feePpm|reserveId/);
    expect(v.steps[0]?.note).toBe("The loan is healthy. The guard is off.");    // Another recorded refusal keeps the plain refusal words: the short note is said only for the fee case it was written for.
    const other = { ...drill, steps: drill.steps.map((st, i) => (i === 3 ? { ...st, note: "protect check right after the fall: RuleOff()" } : st)) } as typeof drill;
    expect(drillView({}, other).steps[3]?.note).toBe("Protect check right after the fall. The guard is off.");
    // The last step's recorded "protect mined 0x..." is a hash on the copy of Base, which Basescan cannot find: it is not shown.
    expect(drill.steps[4]).toHaveProperty("keeper");
    expect(v.steps[4]?.note).toBeNull();
    expect(JSON.stringify(v.steps)).not.toMatch(/protect mined|0xa60e/);
  });
});

describe("the replay of a protect that repaid the whole loan", () => {
  it("reads No debt after, never Aave's no-debt number", () => {
    const max = (2n ** 256n - 1n).toString();
    const repaid = { ...drill, protect: { ...drill.protect, receipt: { ...drill.protect.receipt, healthFactorAfter: max } } };
    const view = drillView({}, repaid as never);
    expect(view.receiptHf.after).toBe("No debt");
    expect(JSON.stringify(view)).not.toContain("115792089237316195423570985008687907853269984665640564039457");
  });
});
