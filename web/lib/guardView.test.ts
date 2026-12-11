import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bannerFor, checkMoved, parseGuardCheck, parseGuardView, positionMoved, type GuardView } from "./guardView";

describe("the 5 s check", () => {
  const v = () => parseGuardView({ ...body, healthFactorWad: "1100000000000000000" });
  const check = (over: Record<string, unknown> = {}) => parseGuardCheck({ block: 101, hasLoan: true, healthFactorWad: "1100000000000000000", debtUnits: "1000000000", ...over });
  it("refuses a check that does not name its block", () => {
    expect(() => parseGuardCheck({ hasLoan: true, healthFactorWad: null, debtUnits: "0" })).toThrow("bad block");
  });
  it("interest is not a move; a rescue, a repay, a borrow or the end of the loan is", () => {
    expect(positionMoved(v(), { hasLoan: true, debtUnits: 1_000_050_000n })).toBe(false);
    expect(positionMoved(v(), { hasLoan: true, debtUnits: 600_000_000n })).toBe(true);
    expect(positionMoved(v(), { hasLoan: true, debtUnits: 1_200_000_000n })).toBe(true);
    expect(positionMoved(v(), { hasLoan: false, debtUnits: 1_000_000_000n })).toBe(true);
  });
  it("only a later block counts, and a health factor that moved counts too", () => {
    expect(checkMoved(v(), check({ debtUnits: "600000000" }))).toBe(true);
    expect(checkMoved(v(), check({ block: 100, debtUnits: "600000000" }))).toBe(false);
    expect(checkMoved(v(), check())).toBe(false);
    expect(checkMoved(v(), check({ healthFactorWad: "1050000000000000000" }))).toBe(true);
  });
});

const LIMITS = { minTriggerWad: "1130000000000000000", maxTriggerWad: "1360000000000000000", minTargetGapWad: "60000000000000000", maxTargetWad: "1610000000000000000" };

const body = {
  block: 100,
  address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", mode: "fork", label: "Replay on a copy of Base", hasLoan: true,
  healthFactor: "1.10", guard: "0x7679D40aA37eB000AAbAED470DB7ba59334Fd594", spoke: "0x17905Db0e4A3514467539956c084180616AE7B8D",
  giver: "0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08", taker: "0x8481204E528735aF2F3391AD98f36E757A56D695",
  usdcToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", chainId: 8453,
  rule: { active: true, trigger: "1.15", target: "1.25", triggerWad: "1150000000000000000", targetWad: "1250000000000000000", stockReserveId: 5, stockSymbol: "NVDAc" },
  approvals: { giver: true, taker: true }, allowanceLeft: "1000000000", supplied: "1000000000", minSlice: "2617949", debtUnits: "1000000000",
  holdings: [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: "1000000000", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" }],
  status: { kind: "on" },
  limits: LIMITS,
};

describe("parseGuardView", () => {
  it("reads the server answer into bigint amounts", () => {
    const v = parseGuardView(body);
    expect(v.rule.active).toBe(true);
    expect(v.rule.trigger).toBe("1.15");
    expect(v.allowanceLeft).toBe(1_000_000_000n);
    expect(v.minSlice).toBe(2_617_949n);
    expect(v.holdings[0]).toMatchObject({ symbol: "NVDAc", decimals: 8, supplied: 1_000_000_000n });
    expect(v.status).toEqual({ kind: "on" });
    expect(v.block).toBe(100);
  });
  it("refuses an answer that does not name the one block it was read at: its figures may come from two blocks", () => {
    const { block: _, ...noBlock } = body;
    expect(() => parseGuardView(noBlock)).toThrow("bad block");
    expect(() => parseGuardView({ ...body, block: "100" })).toThrow("bad block");
  });
  it("reads whether the stock is the loan's only collateral; false when the server does not say", () => {
    expect(parseGuardView({ ...body, stockIsOnlyCollateral: true }).stockIsOnlyCollateral).toBe(true);
    expect(parseGuardView({ ...body, stockIsOnlyCollateral: false }).stockIsOnlyCollateral).toBe(false);
    expect(parseGuardView(body).stockIsOnlyCollateral).toBe(false);
  });
  it("reads the rule bounds from the contract values, each in its own place", () => {
    expect(parseGuardView(body).bounds).toEqual({ minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 });
  });
  it("throws on a body with the wrong shape", () => {
    expect(() => parseGuardView({})).toThrow();
    expect(() => parseGuardView({ ...body, status: { kind: "bogus" } })).toThrow();
    expect(() => parseGuardView({ ...body, allowanceLeft: "x" })).toThrow();
  });
});

const view = (over: Partial<Record<string, unknown>>): GuardView => parseGuardView({ ...body, ...over });

describe("normal waits are a wait, never stuck or an error", () => {
  const when = new Date(1795651425 * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
  it("a cooldown wait says when the guard can act again", () => {
    const b = bannerFor(view({ status: { kind: "waiting" }, wait: { kind: "cooldown", endsAt: 1795651425 } }));
    expect(b?.text).toBe(`The guard just repaid some of your loan. It can step in again at ${when}.`);
    expect(b?.actions).toEqual([]);
    expect(b?.text).not.toMatch(/stuck|error|failed/i);
  });
  it("a window wait with budget left under the minimum repay waits for the next window", () => {
    const b = bannerFor(view({ status: { kind: "waiting" }, wait: { kind: "window", endsAt: 1795651425, budgetLeft: "4250000", minRepay: "5000000" } }));
    expect(b?.text).toBe(
      `The guard has repaid as much as it can for now. It can step in again at ${when}.`,
    );
    expect(b?.text).not.toMatch(/stuck|error|failed/i);
  });
  it("a window wait with budget left at or above the minimum repay says what the guard can repay now", () => {
    const b = bannerFor(view({ status: { kind: "waiting" }, wait: { kind: "window", endsAt: 1795651425, budgetLeft: "7250000", minRepay: "5000000" } }));
    expect(b?.text).toBe(`The guard can repay up to 7.25 USDC now, and more after ${when}.`);
  });
  it("a waiting status without a wait is a bad server answer", () => {
    expect(() => view({ status: { kind: "waiting" } })).toThrow();
  });
});

describe("bannerFor (one banner per status, the ticket's wording)", () => {
  it("has no banner when the guard is on or off", () => {
    expect(bannerFor(view({}))).toBeNull();
    expect(bannerFor(view({ status: { kind: "off" } }))).toBeNull();
  });
  it("stopped from your wallet offers Turn it on again", () => {
    const b = bannerFor(view({ status: { kind: "stopped" }, allowanceLeft: "0" }));
    expect(b?.text).toBe("The guard can't step in because its limit is 0. Turn it on again, or leave it off.");
    expect(b?.actions).toEqual(["turnOnAgain", "leaveOff"]);
  });
  it("approvals removed names the old trigger and target and the default allowance after", () => {
    const b = bannerFor(view({ status: { kind: "approvalsRemoved" }, approvals: { giver: false, taker: true } }));
    expect(b?.text).toBe(
      "The guard lost its permission on Aave, so it can't step in. Turn it off and on again to fix this. Your trigger stays at 1.15 and your target at 1.25. Your guard limit will be 10 NVDAc.",
    );
    expect(b?.actions).toEqual(["offAndOn"]);
  });
  it("not enough stock offers Deposit more or Change guarded stock", () => {
    const b = bannerFor(view({ status: { kind: "notEnoughStock" } }));
    expect(b?.text).toBe("There isn't enough NVDAc left for the guard to step in. Deposit more, or choose another stock.");
    expect(b?.actions).toEqual(["supplyMore", "changeStock"]);
  });
  it("allowance too low is the only status that offers Top up", () => {
    const b = bannerFor(view({ status: { kind: "allowanceTooLow" }, allowanceLeft: "500000000", minSlice: "2617949000" }));
    expect(b?.text).toBe("Your guard limit is too low. It has 5 NVDAc left, but the smallest sale is 26.17949 NVDAc. Raise the limit.");
    expect(b?.actions).toEqual(["topUp"]);
    for (const kind of ["on", "off", "stopped", "approvalsRemoved", "notEnoughStock", "stockPaused", "pricesTooOld", "stuck"]) {
      expect(bannerFor(view({ status: { kind } }))?.actions ?? []).not.toContain("topUp");
    }
  });
  it("market causes have a banner and no action", () => {
    expect(bannerFor(view({ status: { kind: "stockPaused", stock: "NVDAc" } }))).toMatchObject({ text: "Aave has paused NVDAc, so the guard can't step in yet.", actions: [] });
    expect(bannerFor(view({ status: { kind: "pricesTooOld", stock: "NVDAc" } }))?.text).toBe("The latest NVDAc price is over 25 hours old, so the guard is waiting for a new one. On weekends, prices usually return on Sunday at 20:00 ET.");
    expect(bannerFor(view({ status: { kind: "stuck" }, stuckReason: "RepayBelowMinimum(repay=1)" }))?.text).toContain("The amount to repay is too small.");
  });
});

import { flowMessage, guardState, plateFor, turnOffPanelText, utcText } from "./guardView";

const switchState = (v: GuardView) => guardState(v).sw;
const guardWord = (v: GuardView) => guardState(v).word;

describe("plateFor", () => {
  const hf = (wad: string, rule: Partial<{ active: boolean }> = {}, status = "on") =>
    view({ healthFactorWad: wad, status: { kind: status }, rule: { ...body.rule, ...rule } });
  it("compares the health factor with the rule's trigger and target", () => {
    expect(plateFor(hf("1100000000000000000")).tone).toBe("under");
    expect(plateFor(hf("1200000000000000000")).tone).toBe("near");
    expect(plateFor(hf("1250000000000000000")).tone).toBe("healthy");
  });
  it("after a liquidation that left no debt says Liquidation found, never Healthy and never a Liquidated that may be old", () => {
    const none = view({ healthFactorWad: null, status: { kind: "off" }, rule: { ...body.rule, active: false } });
    expect(plateFor(none, true)).toEqual({ tone: "stopped", word: "Liquidation found" });
    expect(plateFor(none).word).toBe("Healthy");
  });
  it("a loan with debt that was liquidated before keeps its own plate", () => {
    expect(plateFor(hf("1250000000000000000"), true).word).toBe("Healthy");
  });
  it("uses 1.15 and 1.25 when no rule is on", () => {
    expect(plateFor(hf("1149999999999999999", { active: false }, "off")).tone).toBe("under");
  });
  it("shows the guard problem word in place of the health word", () => {
    expect(plateFor(view({ status: { kind: "notEnoughStock" } }))).toEqual({ tone: "near", word: "Not enough stock" });
    expect(plateFor(view({ status: { kind: "stopped" } }))).toEqual({ tone: "stopped", word: "Guard stopped" });
  });
  it("in the stuck state the plate follows the health factor, never says Protect stuck", () => {
    const stuck = (wad: string) => view({ healthFactorWad: wad, status: { kind: "stuck" }, stuckReason: "RepayBelowMinimum(repay=1)" });
    expect(plateFor(stuck("1252900000000000000"))).toEqual({ tone: "healthy", word: "Healthy" });
    expect(plateFor(stuck("1200000000000000000"))).toEqual({ tone: "near", word: "Near trigger" });
    expect(plateFor(stuck("1100000000000000000"))).toEqual({ tone: "under", word: "Below trigger" });
    expect(bannerFor(stuck("1252900000000000000"))?.text).toContain("couldn't");
    expect(guardWord(stuck("1252900000000000000"))).toBe("Guard on");
  });
  it("keeps the other problem states' plates as they are", () => {
    const k = (kind: string) => plateFor(view({ healthFactorWad: "1300000000000000000", status: { kind } }));
    expect(k("approvalsRemoved")).toEqual({ tone: "near", word: "Guard cannot act" });
    expect(k("notEnoughStock")).toEqual({ tone: "near", word: "Not enough stock" });
    expect(k("allowanceTooLow")).toEqual({ tone: "near", word: "Guard limit too low" });
    expect(k("stopped")).toEqual({ tone: "stopped", word: "Guard stopped" });
    expect(k("stockPaused")).toEqual({ tone: "stopped", word: "Stock paused" });
    expect(k("pricesTooOld")).toEqual({ tone: "stopped", word: "Prices too old" });
    expect(k("on")).toEqual({ tone: "healthy", word: "Healthy" });
    expect(plateFor(view({ healthFactorWad: "1300000000000000000", status: { kind: "waiting" }, wait: { kind: "cooldown", endsAt: 1 } }))).toEqual({ tone: "healthy", word: "Healthy" });
    expect(k("off")).toEqual({ tone: "healthy", word: "Healthy" });
  });
  it("shows the word beside the switch for every status except off", () => {
    expect(guardWord(view({}))).toBe("Guard on");
    expect(guardWord(view({ status: { kind: "stockPaused" } }))).toBe("Guard waiting");
    expect(guardWord(view({ status: { kind: "stopped" } }))).toBe("Guard stopped");
    expect(guardWord(view({ status: { kind: "allowanceTooLow" } }))).toBe("Guard cannot act");
    expect(guardWord(view({ status: { kind: "off" } }))).toBeNull();
  });
});

describe("allowance nearly used banner", () => {
  const need = 261_068_190n;
  it("says under 0.0001 for a guard limit that rounds to nothing, never 0", () => {
    const b = bannerFor(view({ allowanceLeft: "3000" }), need);
    expect(b?.text).toContain("Your guard limit is running low: under 0.0001 NVDAc left.");
  });
  it("shows when the guard is on and the allowance left is below the estimated stock one protect sells", () => {
    const b = bannerFor(view({ allowanceLeft: "150000000" }), need);
    expect(b?.text).toBe("Your guard limit is running low: 1.5 NVDAc left. The next rescue needs about 2.6107 NVDAc.");
    expect(b?.actions).toEqual(["topUpAllowance"]);
  });
  it("stays away when the allowance covers the estimate, when there is no estimate, or in another status", () => {
    expect(bannerFor(view({ allowanceLeft: "261068190" }), need)).toBeNull();
    expect(bannerFor(view({ allowanceLeft: "150000000" }), null)).toBeNull();
    expect(bannerFor(view({ status: { kind: "off" }, allowanceLeft: "150000000" }), need)).toBeNull();
    expect(bannerFor(view({ status: { kind: "waiting" }, wait: { kind: "cooldown", endsAt: 1795651425 }, allowanceLeft: "150000000" }), need)?.actions).toEqual([]);
  });
  it("never shows together with the allowance too low state", () => {
    const b = bannerFor(view({ status: { kind: "allowanceTooLow" }, allowanceLeft: "150000000", minSlice: "2617949000" }), need);
    expect(b?.actions).toEqual(["topUp"]);
    expect(b?.text).not.toContain("One protect needs");
  });
});

describe("protectPreview", () => {
  it("reads the repay and the slice, and is null when the server sends none", () => {
    expect(view({}).protectPreview).toBeNull();
    expect(view({ protectPreview: { repay: "265088717", slice: "181236125", restToWallet: false } }).protectPreview).toEqual({ repay: 265_088_717n, slice: 181_236_125n, restToWallet: false });
    expect(view({ protectPreview: { repay: "265088718", slice: "181236126", restToWallet: true } }).protectPreview).toEqual({ repay: 265_088_718n, slice: 181_236_126n, restToWallet: true });
    expect(() => view({ protectPreview: { repay: "1", slice: "1", restToWallet: "yes" } })).toThrow();
    expect(() => view({ protectPreview: { repay: "x", slice: "1" } })).toThrow();
  });
});

describe("the guard switch tells the truth (switchState)", () => {
  const s = (kind: string) => switchState(view({ status: { kind } }));
  it("presses neither side while the guard cannot act and the rule is still on the chain", () => {
    for (const kind of ["approvalsRemoved", "allowanceTooLow", "notEnoughStock"]) {
      expect(s(kind)).toBe("neither");
      expect(guardWord(view({ status: { kind } }))).toBe("Guard cannot act");
    }
  });
  it("presses Off when stopped, On when it acts, waits or tries again", () => {
    expect(s("stopped")).toBe("off");
    for (const kind of ["on", "stuck", "stockPaused", "pricesTooOld"]) expect(s(kind)).toBe("on");
    expect(switchState(view({ status: { kind: "waiting" }, wait: { kind: "cooldown", endsAt: 1 } }))).toBe("on");
  });
  it("never shows On beside a banner that says the guard cannot act", () => {
    for (const kind of ["approvalsRemoved", "allowanceTooLow", "notEnoughStock", "stopped"]) {
      expect(s(kind)).not.toBe("on");
    }
  });
  it("shows Guard waiting beside On while a pause or an old price lasts", () => {
    expect(guardWord(view({ status: { kind: "pricesTooOld" } }))).toBe("Guard waiting");
  });
});

describe("cannotAct from the server: the page never reads the stuck reason text", () => {
  const stuckWith = (cannotAct?: string, reason = "Some reason that does not matter") =>
    view({ status: { kind: "stuck" }, stuckReason: reason, ...(cannotAct ? { cannotAct } : {}) });
  it("a stuck loan with cannotAct allowance presses neither side and offers Top up", () => {
    const v = stuckWith("allowance");
    expect(v.cannotAct).toBe("allowance");
    expect(switchState(v)).toBe("neither");
    expect(guardWord(v)).toBe("Guard cannot act");
    expect(bannerFor(v)?.actions).toEqual(["topUp"]);
    expect(bannerFor(v)?.text).toBe("Your health factor is below 1.00, and your guard limit is too low to help. Raise the limit.");
  });
  it("cannotAct stock offers Supply more", () => {
    const v = stuckWith("stock");
    expect(switchState(v)).toBe("neither");
    expect(bannerFor(v)).toMatchObject({ actions: ["supplyMore"], text: "Your health factor is below 1.00, and there isn't enough NVDAc for the guard to help. Deposit more NVDAc." });
  });
  it("the reason text alone changes nothing; a missing or unknown field behaves as before", () => {
    for (const v of [stuckWith(undefined, "Loan is below 1. The allowance limits this protect, so it cannot bring the loan back; the guard cannot act."), stuckWith("bogus")]) {
      expect(v.cannotAct).toBeNull();
      expect(switchState(v)).toBe("on");
      expect(guardWord(v)).toBe("Guard on");
    }
  });
  it("a waiting status shows Guard waiting beside On", () => {
    const v = view({ status: { kind: "waiting" }, wait: { kind: "cooldown", endsAt: 1 } });
    expect(switchState(v)).toBe("on");
    expect(guardWord(v)).toBe("Guard waiting");
  });
});

describe("pressSwitch: every press leads to a real action or is disabled with a reason", () => {
  const press = (v: GuardView, side: "on" | "off") => guardState(v)[side];
  it("approvals removed: On starts the two-step restore, Off the plain turn-off", () => {
    const v = view({ status: { kind: "approvalsRemoved" } });
    expect(press(v, "on")).toEqual({ kind: "turnOff", restart: true });
    expect(press(v, "off")).toEqual({ kind: "turnOff", restart: false });
  });
  it("allowance too low, stopped, not enough stock and stuck-cannot-act: On starts the fix", () => {
    expect(press(view({ status: { kind: "allowanceTooLow" } }), "on")).toEqual({ kind: "fix", action: "topUp" });
    expect(press(view({ status: { kind: "stopped" } }), "on")).toEqual({ kind: "fix", action: "topUp" });
    expect(press(view({ status: { kind: "notEnoughStock" } }), "on")).toEqual({ kind: "fix", action: "supplyMore" });
    expect(press(view({ status: { kind: "stuck" }, cannotAct: "stock" }), "on")).toEqual({ kind: "fix", action: "supplyMore" });
    expect(press(view({ status: { kind: "stopped" } }), "off")).toEqual({ kind: "none" });
    expect(press(view({ status: { kind: "stuck" }, cannotAct: "allowance" }), "off")).toEqual({ kind: "turnOff", restart: false });
  });
  it("pressing the side that is already pressed does nothing", () => {
    expect(press(view({}), "on")).toEqual({ kind: "none" });
    expect(press(view({}), "off")).toEqual({ kind: "turnOff", restart: false });
  });
});

describe("the turn-off panel words", () => {
  it("restore: says two steps, off then on, and Cancel", () => {
    const t = turnOffPanelText({ restart: true, canAct: false });
    expect(t).toMatchObject({
      title: "Fix the guard",
      text: "Step 1 of 2: Turn the guard off. You'll sign once, then send one transaction.",
      note: "Then turn it on again. Your trigger and target will already be filled in.",
    });
    expect(t.cancel).toBe("Cancel");
  });
  it("plain: keeps the old words while the guard acts, and says Cancel where it cannot act", () => {
    expect(turnOffPanelText({ restart: false, canAct: true })).toMatchObject({
      title: "Turn off the guard",
      text: "You'll sign once, then send one transaction.",
      note: "This sets your guard limit to 0, so the guard can't sell your stock. Aave's helper contracts keep their permission, because other apps may use it.",
      cancel: "Keep guard on",
    });
    expect(turnOffPanelText({ restart: false, canAct: false })).toMatchObject({ title: "Turn off the guard", cancel: "Cancel" });
  });
});

const stateOf = (v: GuardView) => guardState(v);

const abiFile = JSON.parse(readFileSync(path.resolve(__dirname, "../../config/abi/TutelaGuard.json"), "utf8")) as { abi?: { type: string; name: string }[] } | { type: string; name: string }[];
const NOT_STUCK = ["HealthAboveTrigger", "RuleOff", "WindowBudgetUsed", "InCooldown"];
const GUARD_ERRORS = (Array.isArray(abiFile) ? abiFile : (abiFile.abi ?? [])).filter((x) => x.type === "error").map((x) => x.name);

// Every reason the server's stuckReason can give, with the cannotAct value the server sends with it (literals, not computed).
const REASONS: [string | null, string | null][] = [
  [null, null],
  ["Loan is below 1. The caller's amount limits this protect, so it cannot bring the loan back.", "waits"],
  ["Loan is below 1. The volume budget limits this protect, so it cannot bring the loan back.", "waits"],
  ["Loan is below 1. The slice cap limits this protect, so it cannot bring the loan back.", "cap"],
  ["Loan is below 1. The allowance limits this protect, so it cannot bring the loan back.", "allowance"],
  ["Loan is below 1. The guarded stock supplied limits this protect, so it cannot bring the loan back.", "stock"],
  // The wording an earlier server sent, which said "the guard cannot act" itself.
  ["Loan is below 1. The caller's amount limits this protect, so it cannot bring the loan back; the guard cannot act.", "waits"],
  ["Loan is below 1. The volume budget limits this protect, so it cannot bring the loan back; the guard cannot act.", "waits"],
  ["Loan is below 1. The slice cap limits this protect, so it cannot bring the loan back; the guard cannot act.", "cap"],
  ["Loan is below 1. The allowance limits this protect, so it cannot bring the loan back; the guard cannot act.", "allowance"],
  ["Loan is below 1. The guarded stock supplied limits this protect, so it cannot bring the loan back; the guard cannot act.", "stock"],
  // Every error of the contract ABI, as the server decodes it, less the four that the server never gives as a stuck reason (its
  // notMarketCauses); only StockOff comes with a cannotAct value.
  ...GUARD_ERRORS.filter((n) => !NOT_STUCK.includes(n)).map((n): [string, string | null] => [`${n}(a=1)`, n === "StockOff" ? "stockOff" : null]),
  ["HealthStaysUnderOne(limit=9, healthFactor=0.97)", null],
];

describe("the state table's reasons", () => {
  it("come from the contract ABI: it has errors, and StockOff is one", () => {
    expect(GUARD_ERRORS.length).toBeGreaterThan(20);
    expect(GUARD_ERRORS).toContain("StockOff");
    expect(GUARD_ERRORS).toContain("HealthStaysUnderOne");
  });
});
const STATUSES = ["off", "stopped", "approvalsRemoved", "notEnoughStock", "allowanceTooLow", "stockPaused", "pricesTooOld", "waiting", "stuck", "on"];

describe("no state contradicts itself: switch, word, banner, On, cancel", () => {
  const combos: { name: string; v: GuardView }[] = [];
  for (const status of STATUSES) {
    for (const [reason, cannotAct] of REASONS) {
      for (const sent of cannotAct === null ? [null, "bogus"] : reason?.includes("; the guard cannot act") ? [cannotAct] : [cannotAct, null]) {
        combos.push({
          name: `${status} | ${reason ?? "no reason"} | cannotAct ${sent ?? "missing"}`,
          v: view({
            status: { kind: status },
            ...(status === "waiting" ? { wait: { kind: "cooldown", endsAt: 1 } } : {}),
            ...(reason === null ? {} : { stuckReason: reason }),
            ...(sent === null ? {} : { cannotAct: sent }),
          }),
        });
      }
    }
  }
  it("covers every status, reason and cannotAct value", () => {
    expect(combos.length).toBeGreaterThan(100);
  });
  it.each(combos)("$name", ({ v }) => {
    const s = stateOf(v);
    // The word says what the switch shows.
    if (v.status.kind === "off") expect(s.word).toBeNull();
    else if (s.sw === "on") expect(["Guard on", "Guard waiting"]).toContain(s.word);
    else if (s.sw === "off") expect(s.word).toBe("Guard stopped");
    else expect(s.word).toBe("Guard cannot act");
    // A banner that says the guard cannot act never sits beside a pressed On; "off" never appears in a banner.
    if (s.banner !== null && /cannot act/i.test(s.banner.text)) expect(s.sw).not.toBe("on");
    if (s.banner !== null) expect(s.banner.text).not.toMatch(/guard is off/i);
    // Where the guard cannot act there is a banner, and "Keep guard on" appears only where it acts.
    if (s.sw !== "on") expect(s.banner).not.toBeNull();
    expect(s.cancel === "Keep guard on").toBe(s.sw === "on");
    expect(s.canAct).toBe(s.sw === "on");
    // On leads to a real fix, or is disabled and the visible banner says what to do.
    if (s.sw === "on") expect(s.on).toEqual({ kind: "none" });
    else if (s.onDisabled) expect(s.banner?.text).toMatch(/[Rr]epay|no other stock/);
    else expect(["fix", "turnOff"]).toContain(s.on.kind);
    if (s.on.kind === "turnOff" && s.on.restart) expect(v.status.kind).toBe("approvalsRemoved");
    // Off is one action, never a restore.
    expect(s.off).toEqual(s.sw === "off" ? { kind: "none" } : { kind: "turnOff", restart: false });
    // The plate never says the guard is stopped or cannot act beside a pressed On, nor that it acts where the word does not.
    if (s.sw === "on") expect(["Guard stopped", "Guard cannot act"]).not.toContain(s.plate.word);
    if (s.plate.word === "Guard cannot act") expect(s.word).toBe("Guard cannot act");
    if (s.plate.word === "Guard stopped") expect(s.word).toBe("Guard stopped");
  });
});

describe("the plate is part of the guard state", () => {
  const v = view({ status: { kind: "on" } });
  it("says the state is not known when the switch does", () => {
    expect(guardState(v, null, "checking").plate).toEqual({ tone: "stopped", word: "Checking" });
    expect(guardState(v, null, "old").plate).toEqual({ tone: "stopped", word: "Not current" });
    expect(guardState(v, null, "beforeChange").plate).toEqual({ tone: "stopped", word: "Not current" });
  });
  it("says No debt when the loan lost its debt while the page was open, and Liquidation found after a liquidation", () => {
    expect(guardState(v, null, "now", 0, { debtGone: true }).plate).toEqual({ tone: "stopped", word: "No debt" });
    expect(guardState(view({ healthFactorWad: null }), null, "now", 0, { liquidated: true }).plate).toEqual({ tone: "stopped", word: "Liquidation found" });
  });
  it("is the loan's own plate otherwise", () => {
    expect(guardState(view({ status: { kind: "notEnoughStock" } })).plate).toEqual({ tone: "near", word: "Not enough stock" });
  });
});

describe("slice cap and waiting limits", () => {
  it("cap: neither side, On disabled, the banner names repaying", () => {
    const s = guardState(view({ status: { kind: "stuck" }, cannotAct: "cap" }));
    expect(s).toMatchObject({ sw: "neither", word: "Guard cannot act", onDisabled: true, canAct: false });
    expect(s.banner?.text).toContain("Repay part of your loan.");
  });
  it("waits: On with the waiting word", () => {
    const s = guardState(view({ status: { kind: "stuck" }, cannotAct: "waits" }));
    expect(s).toMatchObject({ sw: "on", word: "Guard waiting", onDisabled: false, canAct: true });
  });
});

describe("stock turned off for good", () => {
  const other = { reserveId: 6, symbol: "AAPLc", decimals: 8, supplied: "500", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" };
  it("with another stock: neither side, On opens change stock", () => {
    const v = view({ status: { kind: "stuck" }, cannotAct: "stockOff", holdings: [...(body.holdings as unknown[]), other] });
    const s = guardState(v);
    expect(s).toMatchObject({ sw: "neither", word: "Guard cannot act", canAct: false, onDisabled: false, on: { kind: "fix", action: "changeStock" } });
    expect(s.banner?.text).toBe("The guard no longer supports this stock. Choose another one.");
  });
  it.each(STATUSES.filter((s) => s !== "off"))("status %s: the server's word that the stock is off wins over it, and nothing says that the guard can act", (status) => {
    const v = view({ status: { kind: status }, cannotAct: "stockOff", ...(status === "waiting" ? { wait: { kind: "cooldown", endsAt: 1 } } : {}) });
    const s = guardState(v);
    expect(s).toMatchObject({ sw: "neither", word: "Guard cannot act", canAct: false });
    expect(s.banner?.text).toContain("The guard no longer supports this stock");
    expect(s.banner?.text).not.toMatch(/can act again|waiting|try again/i);
    expect(v.wait).toBeNull();
  });
  it("with no other stock: On is disabled and the banner says why", () => {
    const s = guardState(view({ status: { kind: "stuck" }, cannotAct: "stockOff" }));
    expect(s).toMatchObject({ sw: "neither", onDisabled: true });
    expect(s.banner?.text).toBe("The guard no longer supports this stock, and your loan has no other stock it can use.");
  });
});

describe("flow messages never contradict the guard state", () => {
  const kinds = ["setup", "topUp", "changeRule", "turnOff", "restart"] as const;
  const texts = { setup: "The guard is on.", topUp: "The guard limit is now 5 NVDAc.", changeRule: "The rule is now trigger 1.20, target 1.25.", turnOff: "The guard is off.", restart: "The guard is off. Review the form and turn it on again." };
  const reasons = REASONS.map(([r, c]) => [r, c] as const);
  for (const status of STATUSES) {
    for (const [reason, cannotAct] of reasons) {
      for (const kind of kinds) {
        it(`${kind} | ${status} | ${cannotAct ?? "no cannotAct"}`, () => {
          const v = view({
            status: { kind: status },
            rule: { ...(body.rule as object), active: status !== "off" },
            ...(status === "waiting" ? { wait: { kind: "cooldown", endsAt: 1 } } : {}),
            ...(reason === null ? {} : { stuckReason: reason }),
            ...(cannotAct === null ? {} : { cannotAct }),
          });
          const gs = guardState(v);
          const m = flowMessage(kind, texts[kind], gs, v.rule.active);
          if (m === null) return;
          if (/guard is on/i.test(m)) expect(gs.sw === "on" && ["Guard on", "Guard waiting"].includes(gs.word ?? "")).toBe(true);
          if (m === "The guard is on.") expect(gs.word).toBe("Guard on");
          if (/cannot act/i.test(m)) expect(gs.sw).not.toBe("on");
          if (/guard is off/i.test(m)) expect(v.rule.active).toBe(false);
        });
      }
    }
  }
  it("setup after the transaction says what the state is", () => {
    const cannot = guardState(view({ status: { kind: "stuck" }, cannotAct: "allowance" }));
    expect(flowMessage("setup", "The guard is on.", cannot, true)).toBe("Your transaction went through, but the guard can't step in yet. The status message says why.");
    expect(flowMessage("setup", "The guard is on.", guardState(view({})), true)).toBe("The guard is on.");
    expect(flowMessage("setup", "The guard is on.", guardState(view({})), false)).toBeNull();
    expect(flowMessage("setup", "The guard is on.", guardState(view({ status: { kind: "stockPaused" } })), true)).toBe("The guard is on, but it's waiting. The status message says why.");
  });
  it.each(["turnOff", "restart"] as const)("%s: until a later read, it says that the turn-off went through", (kind) => {
    const before = guardState(view({}), null, "beforeChange");
    expect(flowMessage(kind, "The guard is off.", before, true)).toBe("Your turn-off went through. This page has not read the guard again yet.");
    expect(flowMessage(kind, "The guard is off.", guardState(view({})), true)).toBe("Your turn-off went through, but the latest check shows the guard on. Reload the page.");
    expect(flowMessage(kind, "The guard is off.", guardState(view({})), false)).toBe("The guard is off.");
  });
  it("setup: until a later read, it says only what the transaction did", () => {
    expect(flowMessage("setup", "The guard is on.", guardState(view({}), null, "beforeChange"), false)).toBe("The transaction went through. This page has not read the guard again yet.");
    expect(flowMessage("setup", "The guard is on.", guardState(view({}), null, "old"), true)).toBe("The transaction went through.");
  });
});

describe("a state that is not known now is never shown as on", () => {
  const unknown = (["old", "beforeChange"] as const).flatMap((trust) => STATUSES.map((status) => ({ trust, status })));
  it.each(unknown)("$status, $trust: no side pressed, the word and the banner say not known, nothing claims that the guard acts", ({ trust, status }) => {
    const v = view({ status: { kind: status }, ...(status === "waiting" ? { wait: { kind: "cooldown", endsAt: 1 } } : {}) });
    const s = guardState(v, null, trust, 1_795_651_425_000);
    expect(s).toMatchObject({ sw: "neither", word: "Guard state not known", known: false, canAct: false, cancel: "Cancel", onDisabled: true, showPlan: false });
    expect(s.on).toEqual({ kind: "none" });
    expect(s.off).toEqual({ kind: "turnOff", restart: false });
    expect(s.banner?.actions).toEqual([]);
    expect(s.banner?.text).toMatch(trust === "old" ? /^We cannot check your guard right now/ : /^The guard's state is not known/);
    expect(s.banner?.text).not.toMatch(/guard is (on|off|waiting)|can act/i);
    for (const kind of ["setup", "turnOff", "restart"] as const) {
      expect(flowMessage(kind, "The guard is on.", s, v.rule.active) ?? "").not.toMatch(/guard is (on|off)/i);
    }
  });
  it("an old state says plainly that the page cannot check, never when it last did, and never that the guard works", () => {
    const text = guardState(view({}), null, "old", 1_795_651_425_000).banner?.text;
    expect(text).toBe("We cannot check your guard right now. This page may be out of date. Try again in a minute.");
    expect(text).not.toMatch(/UTC|\d{4}|works|is on|can act/);
  });
  it("a quiet state shows the last good state as it was, with no banner, and nothing may be signed on it", () => {
    const v = view({});
    const now = guardState(v, null, "now");
    const quiet = guardState(v, null, "quiet");
    expect(quiet.banner).toBeNull();
    expect(quiet.word).toBe(now.word);
    expect(quiet.plate).toEqual(now.plate);
    expect(quiet.canAct).toBe(false);
    expect(quiet.onDisabled).toBe(true);
    expect(quiet.on).toEqual({ kind: "none" });
  });
  it("the guard's plan shows only while the guard acts", () => {
    expect(guardState(view({})).showPlan).toBe(true);
    expect(guardState(view({ status: { kind: "approvalsRemoved" } })).showPlan).toBe(false);
  });
});

describe("a guarded stock capped under the smallest repay", () => {
  const capped = (over: Record<string, unknown> = {}) => view({ status: { kind: "on" }, cannotAct: "stockCapped", ...over });
  it("says what is true: a small repay may still run, anything larger does not, and never Guard on", () => {
    const s = guardState(capped());
    expect(s).toMatchObject({ known: true, canAct: false, sw: "neither", word: "Guard may not act", showPlan: false });
    expect(s.banner?.text).toBe(
      "The guard may not be able to step in, because it can only sell a little of this stock at a time. Your loan has no other stock it can use.",
    );
    expect(s.banner?.text).not.toContain("cannot act");
    expect(flowMessage("setup", "The guard is on.", s, true)).toBe("Your transaction went through, but the guard may not be able to step in. The status message says why.");
  });
  it("offers another stock when the loan has one, also while the guard waits", () => {
    const other = { reserveId: 0, symbol: "AAPLc", decimals: 8, supplied: "1", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" };
    const v = capped({ status: { kind: "waiting" }, wait: { kind: "cooldown", endsAt: 1_800_000_000 }, holdings: [...(body.holdings as unknown[]), other] });
    expect(guardState(v).banner).toMatchObject({ actions: ["changeStock"] });
    expect(guardState(v).word).toBe("Guard may not act");
  });
  it.each(["stopped", "approvalsRemoved", "notEnoughStock", "allowanceTooLow"])("%s is worse and keeps its own word", (kind) => {
    expect(guardState(capped({ status: { kind } })).word).not.toBe("Guard may not act");
    expect(guardState(capped({ status: { kind } })).canAct).toBe(false);
  });
});
