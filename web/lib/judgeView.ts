import data from "../../docs/judge/judge.json";
import narration from "../../docs/demo/narration.json";
import forkFile from "../../config/tutela.json";
import { mainnetLinks, type MainnetValues } from "./judgeLinks";
import type { Segment } from "./readmeTable";

/** The labels the judge page puts on every number. */
export const MARKET_LABEL = data.marketLabel;
/** The page's fork tag, the same words as the label on every screen that shows fork data. */
export const FORK_NUMBERS_LABEL = forkFile.fork.label;
export const FORK_BLOCK = forkFile.fork.blockNumber;
export const RECEIPT_LABEL = "builder test";

// The fact is the demo narration's own words (beat 1, second and third spoken line), so the dates are written once.
const spoken = narration.beats[0]?.spoken ?? [];
const weekdayFact = `${spoken[1]} ${spoken[2]}`;

export type VerifyRow = { what: string; where: Segment[]; result: Segment[] };
export type NumberRow = { number: string; value: string; source: Segment[] };
export type ReceiptRow = { hash: Segment[]; what: string; suffix: string };
export type JudgeView = {
  weekdayFact: string;
  verify: VerifyRow[];
  market: NumberRow[];
  fork: NumberRow[];
  receipts: ReceiptRow[];
};

type Cell = Segment[];
const text = (cell: Cell | undefined): string =>
  (cell ?? []).map((s) => (s.t === "text" || s.t === "code" ? s.v : s.label)).join("");
const external = (label: string, href: string): Segment => ({ t: "external", label, href });

/** The page's content: the README tables, plus a mainnet link wherever its value exists. */
export function judgeView(values: MainnetValues): JudgeView {
  const links = mainnetLinks(values);
  const verify = (data.verify as Cell[][]).map(([what, where, result]) => ({
    what: text(what),
    where: where ?? [],
    result: result ?? [],
  }));
  const guardRow = verify[0];
  if (guardRow && links.guard && links.source) {
    guardRow.where = [external(links.guard.address, links.guard.href)];
    guardRow.result = [external("Basescan source", links.source.href)];
  }
  const receiptRow = verify[verify.length - 1];
  if (receiptRow && links.receipt) receiptRow.result = [external(`first protect receipt (${RECEIPT_LABEL})`, links.receipt.href)];

  const numbers = (rows: Cell[][]): NumberRow[] =>
    rows.map(([number, value, source]) => ({ number: text(number), value: text(value), source: source ?? [] }));
  const receipts = (data.receipts as Cell[][]).map(([hash, what, suffix]) => ({
    hash: hash ?? [],
    what: text(what),
    suffix: text(suffix),
  }));
  const protect = receipts.find((r) => r.what.startsWith("first protect"));
  if (protect && links.receipt) protect.hash = [external(links.receipt.hash, links.receipt.href)];
  return {
    weekdayFact,
    verify,
    market: numbers(data.market as Cell[][]),
    fork: numbers(data.fork as Cell[][]),
    receipts,
  };
}
