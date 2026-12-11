import { HOW_IT_WORKS, knownLimits } from "@/lib/limits";
import { guardLimits } from "@/lib/termsConfig";

/** How it works and Known limits, the same words on the health page and the loan page (lib/limits.ts). */
export function LimitsBlock() {
  return (
    <section className="t-how" aria-label="How it works and known limits">
      <h2>How it works</h2>
      <p>{HOW_IT_WORKS}</p>
      <h2 className="t-how-limits" id="known-limits">
        Known limits
      </h2>
      <ul>
        {knownLimits(guardLimits()).map((line) => (
          <li key={line} data-limit-line>
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}
