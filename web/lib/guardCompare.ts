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

type RunSource = { block: number; date: string; raw?: Record<string, string> };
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
  const outcome = (r: string): Outcome => ({ hf: figure("hf", r), liquidated: BigInt(r) < WAD });
  const spoken = narration.beats.flatMap((b) => b.spoken).join(" ");
  const at = spoken.indexOf(LIMIT_START);
  if (at < 0) throw new Error("the narration has no line that the guard cannot save every loan");
  return {
    run,
    block: src.block,
    date: src.date,
    forkLabel: narration.forkTag,
    withGuard: outcome(withRaw),
    withoutGuard: outcome(withoutRaw),
    limit: spoken.slice(at),
  };
}
