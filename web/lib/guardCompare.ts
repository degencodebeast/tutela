import narration from "../../docs/demo/narration.json";
import runs from "../../docs/demo/runs.json";
import { figure } from "./demoFigures";

const WAD = 10n ** 18n;
const WITH_KEY = "guardHfAfterSecondFall";
const WITHOUT_KEY = "noGuardHfAfterSecondFall";
const LIMIT_START = "The guard cannot save every loan";

export type Outcome = { hf: string; liquidated: boolean };
export type GuardCompare = {
  run: string;
  block: number;
  date: string;
  forkLabel: string;
  withGuard: Outcome;
  withoutGuard: Outcome;
  limit: string;
};

type RunSource = { block: number; date: string; raw?: Record<string, string>; values?: Record<string, string> };
type NarrationNumber = { source: string; run?: string; key?: string };

const sources: Record<string, RunSource> = runs.sources;
const numbers: NarrationNumber[] = narration.beats.flatMap((b) => b.numbers as NarrationNumber[]);

function runOf(key: string): string {
  const n = numbers.find((x) => x.key === key);
  if (n?.source !== "run" || n.run === undefined) throw new Error(`narration number ${key} has no recorded run`);
  return n.run;
}

/**
 * The same price fall with and without the guard. Both health factors come from the one recorded run the narration names
 * for them; the outcome follows from the raw value (under 1.00 is liquidated), not from a stored word.
 */
export function guardCompare(): GuardCompare {
  const run = runOf(WITH_KEY);
  if (runOf(WITHOUT_KEY) !== run) throw new Error("the two outcomes come from different runs");
  const src = sources[run];
  const raw = src?.raw;
  const withRaw = raw?.[WITH_KEY];
  const withoutRaw = raw?.[WITHOUT_KEY];
  if (src === undefined || withRaw === undefined || withoutRaw === undefined) throw new Error(`run ${run} has no raw values`);
  // The liquidation is the run's recorded transaction. The raw health factor must agree with it.
  const liquidationTx = src.values?.liquidationTx;
  const outcome = (r: string, liquidated: boolean): Outcome => {
    if ((BigInt(r) < WAD) !== liquidated) throw new Error(`run ${run}: health factor and liquidation record disagree`);
    return { hf: figure("hf", r), liquidated };
  };
  const line = narration.beats.flatMap((b) => b.spoken).find((l) => l.includes(LIMIT_START));
  if (line === undefined) throw new Error("the narration has no line that the guard cannot save every loan");
  return {
    run,
    block: src.block,
    date: src.date,
    forkLabel: narration.forkTag,
    withGuard: outcome(withRaw, false),
    withoutGuard: outcome(withoutRaw, liquidationTx !== undefined),
    limit: line.slice(line.indexOf(LIMIT_START)),
  };
}
