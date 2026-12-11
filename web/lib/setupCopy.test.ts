import { describe, expect, it } from "vitest";
import { guardCanDo, guardAims, mayTakeSentence, payLines, signSteps, signStepsHeading } from "./setupCopy";

describe("the setup card copy", () => {
  it("says what the guard can do, with the trigger, the stock and the guard limit", () => {
    expect(guardCanDo({ trigger: 118, symbol: "NVDAc", limit: "7.5" })).toBe(
      "If your health factor falls below 1.18, the guard can sell some of your NVDAc and repay your loan. It can use up to 7.5 NVDAc.",
    );
    expect(guardCanDo({ trigger: 115, symbol: "NVDAc", limit: "" })).toBe(
      "If your health factor falls below 1.15, the guard can sell some of your NVDAc and repay your loan. It can use up to the guard limit you set.",
    );
  });
  it("says where it aims, or that a small loan is repaid in full", () => {
    expect(guardAims({ target: 133, repaysWholeLoan: false })).toBe("It tries to bring your health factor back to about 1.33.");
    expect(guardAims({ target: 133, repaysWholeLoan: true })).toBe("This loan is small, so the guard repays all of it.");
  });
  it("says about how much it may sell, at today's prices, or that it cannot estimate it", () => {
    const ok = { kind: "ok", symbol: "NVDAc", priceAtTrigger: "150.00", repayUsdc: "439.64", stockSold: "2.99540000", healthFactorAfter: "1.31" } as const;
    expect(mayTakeSentence(ok)).toBe("About 2.9954 NVDAc, at today's prices. The real amount may differ.");
    expect(mayTakeSentence({ kind: "error" })).toBe("We can't estimate this right now. The limit above still applies.");
    expect(mayTakeSentence({ kind: "reading" })).toBe("Updating the estimate.");
  });
  it("lists what the borrower pays when the guard acts, from the guard limits file", () => {
    expect(payLines({ bandCeilingBps: 250, feeBps: 10, tipMaxBps: 200 })).toEqual([
      "Tutela's fee: up to 0.1% of the amount repaid",
      "Tip to whoever runs the rescue: up to 2% of the amount repaid",
      "The stock may sell for up to 2.5% below the market price",
    ]);
  });
  it("lists the wallet steps, with the network fee of each, and counts them in the heading", () => {
    const steps = signSteps({ limit: "7.5", symbol: "NVDAc" });
    expect(steps).toEqual([
      "Let Aave's helper contracts act on your loan (no network fee)",
      "Let the guard use up to 7.5 NVDAc (no network fee)",
      "Turn on the guard (small network fee)",
    ]);
    expect(signStepsHeading(steps.length)).toBe("Your wallet will ask you three times");
    expect(signStepsHeading(2)).toBe("Your wallet will ask you two times");
    expect(signSteps({ limit: "", symbol: "NVDAc" })[1]).toBe("Let the guard use up to your guard limit of NVDAc (no network fee)");
  });
});
