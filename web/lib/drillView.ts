import recorded from "../../docs/drill/drill.json";
import { railPercent } from "./health";
import { mainnetLinks, type MainnetValues } from "./judgeLinks";
import type { Receipt } from "./loanApi";
import { plainRefusal } from "./plainRefusal";
import { amountText, receiptRows } from "./receiptView";
import { healthFactorFromWad } from "./healthFactorText";

export type DrillStatus = { key: "healthy" | "near" | "under"; word: string };
export type DrillStep = {
  /** The recorded name of the step (docs/drill/drill.json). */
  name: string;
  /** The plain name the page shows. */
  title: string;
  block: number;
  /** The block with thousands marks, for small print. */
  blockText: string;
  healthFactor: string;
  /** The stock price at that step, from the recording. */
  oraclePrice: string;
  note: string | null;
  status: DrillStatus;
  /** Where the health factor sits on the rail from 1.00 to 1.60, in percent. */
  railPercent: number;
  guard: "on" | "off";
};
export type DrillView = {
  label: string;
  forkBlock: string;
  steps: DrillStep[];
  rule: { trigger: string; target: string; triggerPercent: number; targetPercent: number };
  /** One point per recorded step. x is the step's place in the run and y its recorded price, both 0 to 100 (y grows downward). Nothing between two steps is drawn as a value. */
  chart: { points: { x: number; y: number }[] };
  receipt: { label: string; value: string }[];
  receiptHf: { before: string; after: string };
  fullReceipt: { label: string; value: string }[];
  mainnetReceipt: { hash: string; href: string } | null;
};

/** The plain name of each recorded step. A step with no entry here keeps its recorded name. */
const TITLES: Record<string, string> = {
  staged: "Loan open",
  "rule set on the page": "Guard on",
  fell: "Price falls",
  settled: "Price settled",
  protected: "Tutela steps in",
};

/**
 * Short notes for two recorded steps, each said only when the recorded note is the one it was written for: the staged loan
 * with the guard off, and the protect check refused for the trading fee. Any other note goes through `plainNote`.
 */
function shortNote(name: string, note: string): string | null {
  if (name === "staged" && note.includes("guard off")) return "The loan is healthy. The guard is off.";
  if (name === "settled" && /: FeeAtCeiling\(/.test(note)) return "The price just fell, and the trading fee is too high. The guard waits.";
  return null;
}

/** A recorded note that ends in a raw refusal ("check: Name(arg=value)") is shown through the plain refusal words. Any other note is shown as recorded. */
function plainNote(note: string): string {
  const m = /^(.*?): ([A-Za-z]\w*\(.*\))$/.exec(note);
  if (m === null) return note;
  const head = (m[1] ?? "").charAt(0).toUpperCase() + (m[1] ?? "").slice(1);
  return `${head}. ${plainRefusal(m[2] ?? "")}`;
}

/** The recorded step at which the rule is set on the page, which turns the guard on. */
const RULE_SET_STEP = "rule set on the page";

const WAD = 10n ** 18n;
const wadOf = (decimal: string): bigint => {
  const [whole = "0", frac = ""] = decimal.split(".");
  return BigInt(whole) * WAD + BigInt(frac.padEnd(18, "0").slice(0, 18));
};

/** The stand-in stock token on the copy of Base has 8 decimals (contracts/src/fork/StandInStockToken.sol; a test reads that file). */
const STOCK_DECIMALS = 8;

type Recording = typeof recorded;

/** The recorded drill (docs/drill/drill.json) as text for the page. Fork data only: the mainnet receipt link comes from `values`. Every number shown is a recorded value; none is calculated between two steps. */
export function drillView(values: MainnetValues, drill: Recording = recorded): DrillView {
  const trigger = wadOf(drill.trigger);
  const target = wadOf(drill.target);
  const prices = drill.steps.map((s) => BigInt(s.oraclePrice));
  const hi = prices.reduce((a, b) => (a > b ? a : b));
  const lo = prices.reduce((a, b) => (a < b ? a : b));
  // The guard is on from the step that sets the rule on the page, and off before it (or always, if the recording has no such step).
  const ruleAt = drill.steps.findIndex((s) => s.name === RULE_SET_STEP);
  const steps = drill.steps.map((s, i): DrillStep => {
    // The recorded "keeper" line of the last step ("protect mined 0x...") is a hash on the copy of Base: Basescan cannot find it, so it is not shown.
    const note = "note" in s ? s.note : null;
    const hf = BigInt(s.healthFactor);
    const status: DrillStatus =
      hf < trigger ? { key: "under", word: "Below trigger" } : hf < target ? { key: "near", word: "Near trigger" } : { key: "healthy", word: "Healthy" };
    return {
      name: s.name,
      title: TITLES[s.name] ?? s.name,
      block: s.block,
      blockText: s.block.toLocaleString("en-US"),
      healthFactor: healthFactorFromWad(hf, 4),
      oraclePrice: amountText(BigInt(s.oraclePrice), 8, 2),
      note: note === undefined || note === null ? null : (shortNote(s.name, note) ?? plainNote(note)),
      status,
      railPercent: railPercent(hf),
      guard: ruleAt >= 0 && i >= ruleAt ? "on" : "off",
    };
  });
  const last = Math.max(drill.steps.length - 1, 1);
  const points = prices.map((p, i) => ({
    x: (i / last) * 100,
    y: hi === lo ? 50 : 10 + (Number(hi - p) / Number(hi - lo)) * 80,
  }));
  const r = drill.protect.receipt;
  const usdc = (v: string) => `${amountText(BigInt(v), 6, 2)} USDC`;
  const hfBefore = healthFactorFromWad(BigInt(r.healthFactorBefore), 4);
  const hfAfter = healthFactorFromWad(BigInt(r.healthFactorAfter), 4);
  const full: Receipt = {
    txHash: drill.protect.txHash,
    blockNumber: drill.protect.blockNumber,
    caller: r.caller,
    healthFactor: hfAfter,
    healthFactorBefore: hfBefore,
    borrower: r.borrower,
    stockReserveId: Number(r.stock),
    stockSymbol: drill.stock,
    stockDecimals: STOCK_DECIMALS,
    repay: BigInt(r.repay),
    stockWithdrawn: BigInt(r.stockWithdrawn),
    stockSold: BigInt(r.stockSold),
    stockResupplied: BigInt(r.stockResupplied),
    usdcReceived: BigInt(r.usdcReceived),
    oraclePrice: BigInt(r.oraclePrice),
    twapPrice: BigInt(r.twapPrice),
    floorPrice: BigInt(r.floorPrice),
    fee: BigInt(r.fee),
    tip: BigInt(r.tip),
  };
  return {
    label: "Recorded on a copy of Base. No real money.",
    forkBlock: drill.pinnedForkBlock.toLocaleString("en-US"),
    steps,
    rule: { trigger: drill.trigger, target: drill.target, triggerPercent: railPercent(trigger), targetPercent: railPercent(target) },
    chart: { points },
    receipt: [
      { label: "Repaid", value: usdc(r.repay) },
      { label: "USDC from the sale", value: usdc(r.usdcReceived) },
      { label: "Fee", value: usdc(r.fee) },
      { label: "Tip", value: usdc(r.tip) },
    ],
    receiptHf: { before: hfBefore, after: hfAfter },
    fullReceipt: receiptRows(full),
    mainnetReceipt: mainnetLinks(values).receipt,
  };
}
