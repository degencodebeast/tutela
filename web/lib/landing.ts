import runsFile from "../../docs/demo/runs.json";
import { figure } from "./demoFigures";
import { percent } from "./guardLimits";
import type { GuardLimits } from "./staticPages";

/** The eight stocks the guard works with (the same list as the loan page and the guard-off steps). */
export const STOCKS = ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"] as const;

export const X_URL = "https://x.com/use_tutela";

/** The public repository address. Empty while the repository is private: every GitHub link on the start page is then hidden. */
export const GITHUB_URL = "";

/** The line the start page shows about the closed regions. It matches the region page and the Terms. */
export const US_LINE = "Not available in the United States or in countries under US sanctions.";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const WAD = /^\d{1,30}$/;

/**
 * The two replay health factors of the start page, from the recorded run the demo narration uses: the loan after two
 * price falls with no guard, and the same loan with the guard. Cut to two decimals like every health factor on the site.
 * Missing or malformed data gives nothing, so the page shows no number rather than a typed one.
 */
export function replayFigures(runs: unknown): { withoutGuard: string; withGuard: string } | null {
  const sources = isRecord(runs) && isRecord(runs.sources) ? Object.values(runs.sources) : [];
  for (const s of sources) {
    const raw = isRecord(s) ? s.raw : undefined;
    if (!isRecord(raw)) continue;
    const a = raw.noGuardHfAfterSecondFall;
    const b = raw.guardHfAfterSecondFall;
    if (typeof a === "string" && typeof b === "string" && WAD.test(a) && WAD.test(b)) {
      return { withoutGuard: figure("hf", a), withGuard: figure("hf", b) };
    }
  }
  return null;
}

export const landingReplay = () => replayFigures(runsFile);

/** The "You stay in control" points. The numbers come from the guard limits file the Terms page also uses. */
export function controlPoints(limits: GuardLimits): string[] {
  return [
    "Your stock stays in your own Aave loan.",
    "You set the most Tutela may sell.",
    `A sale can be up to ${percent(limits.bandCeilingBps)}% below the market price.`,
    "Turn it off any time.",
    `It costs ${percent(limits.feeBps)}% of what it repays, plus a tip of up to ${percent(limits.tipMaxBps)}%.`,
  ];
}

/** The footer links in order. GitHub appears only for an https address. */
export function footerLinks(github: string): { label: string; href: string }[] {
  return [
    { label: "Terms", href: "/terms" },
    ...(/^https:\/\/\S+$/.test(github) ? [{ label: "GitHub", href: github }] : []),
    { label: "X", href: X_URL },
  ];
}
