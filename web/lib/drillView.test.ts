import { describe, expect, it } from "vitest";
import { drillView } from "./drillView";

describe("drill replay view", () => {
  it("lists the recorded steps in order with their block, health factor and oracle price", () => {
    const v = drillView({});
    expect(v.steps.map((s) => s.name)).toEqual(["staged", "rule set on the page", "fell", "settled", "protected"]);
    expect(v.steps[0]).toMatchObject({ block: 62300099, healthFactor: "1.30", oraclePrice: "149.91" });
    expect(v.steps[2]).toMatchObject({ block: 62300220, healthFactor: "1.1049", oraclePrice: "127.42" });
    expect(v.steps[4]).toMatchObject({ block: 62300239, healthFactor: "1.2566" });
  });
  it("labels the recording with the fork block and never calls it mainnet", () => {
    const v = drillView({});
    expect(v.label).toBe("recorded on a copy of Base (not real money) at block 62,300,000");
  });
  it("gives the receipt fields of the recorded protect", () => {
    const rows = drillView({}).receipt;
    expect(rows).toContainEqual({ label: "Repaid", value: "220.59 USDC" });
    expect(rows).toContainEqual({ label: "Health factor before", value: "1.1049" });
    expect(rows).toContainEqual({ label: "Health factor after", value: "1.2566" });
  });
  it("hides the mainnet receipt link until its value exists", () => {
    expect(drillView({}).mainnetReceipt).toBeNull();
    const tx = "0x" + "ef".repeat(32);
    expect(drillView({ protectTx: tx }).mainnetReceipt).toEqual({ hash: tx, href: `https://basescan.org/tx/${tx}` });
  });
});
