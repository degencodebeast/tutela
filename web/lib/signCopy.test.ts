import { describe, expect, it } from "vitest";
import { SETUP_SIGN_STEPS, signScreen } from "./signCopy";

describe("the setup signing screens", () => {
  const o = { steps: SETUP_SIGN_STEPS, limit: "7.5", symbol: "NVDAc" };
  it("step 1 asks for Aave's helper contracts, says they cannot borrow, and that it costs no network fee", () => {
    expect(signScreen("managers", o)).toEqual({
      heading: "Step 1 of 3: Let Aave's helper contracts act on your loan",
      lines: [
        "Two Aave contracts need your permission to repay your loan and withdraw your stock. They cannot borrow without a separate permission from you.",
        "Nothing moves when you sign, and there is no network fee. Your wallet will show Aave's contract.",
      ],
      button: "Sign in your wallet",
    });
  });
  it("step 2 sets the guard limit", () => {
    expect(signScreen("permit", o)).toEqual({
      heading: "Step 2 of 3: Set the guard limit",
      lines: ["This lets the guard use up to 7.5 NVDAc to protect your loan. Nothing moves when you sign, and there is no network fee. Your wallet will show Aave's contract."],
      button: "Sign in your wallet",
    });
  });
  it("step 3 turns the guard on, for a small network fee", () => {
    expect(signScreen("send", o)).toEqual({
      heading: "Step 3 of 3: Turn on the guard",
      lines: ["This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract."],
      button: "Turn on the guard",
    });
  });
  it("numbers again when a path skips a step", () => {
    const two = { ...o, steps: ["permit", "send"] as const };
    expect(signScreen("permit", two).heading).toBe("Step 1 of 2: Set the guard limit");
    expect(signScreen("send", two).heading).toBe("Step 2 of 2: Turn on the guard");
  });
});
