import type { DrillView } from "@/lib/drillView";
import type { Outcome } from "@/lib/guardCompare";
import type { VerifyView } from "@/lib/verifyView";
import { REPLAY_ESTIMATE, realCaseFields, realCaseLink, realCaseSentences } from "@/lib/realCase";
import { DrillReplay } from "./DrillReplay";
import { LoanTestProof } from "./LoanTestProof";
import { loanTestProofView } from "@/lib/loanTestProof";
import "./verify.css";

const Screws = () => (
  <>
    <span aria-hidden="true" className="tv-screw tv-s1" />
    <span aria-hidden="true" className="tv-screw tv-s2" />
    <span aria-hidden="true" className="tv-screw tv-s3" />
    <span aria-hidden="true" className="tv-screw tv-s4" />
  </>
);

function Case({ name, outcome, tag, blue }: { name: string; outcome: Outcome; tag: string; blue: boolean }) {
  const [cls, icon, word] = outcome.liquidated ? ["tv-st-under", "tv-i-under", "Liquidated"] : ["tv-st-ok", "tv-i-ok", "Still open"];
  return (
    <div className="tv-plate tv-case">
      <Screws />
      <strong>{name}</strong>
      <div className="tv-well">
        <div className="tv-row">
          <span className="tv-lbl">Health factor</span>
          <span className="tv-tag">{tag}</span>
        </div>
        <div className="tv-hfRow">
          <span className={blue ? "tv-hf tv-blue" : "tv-hf"}>{outcome.hf}</span>
          <span className={`tv-st ${cls}`}>
            <span aria-hidden="true" className={icon} />
            {word}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The Verify page body (design screen "verify"). The commands, hashes, test seams and measured numbers are in
 * docs/technical-checks.md; `technicalHref` is its address in the public repository, or null while that address is empty.
 */
export function JudgeContent({ view, drill, technicalHref, startAtReceipt = false }: { view: VerifyView; drill: DrillView; technicalHref: string | null; startAtReceipt?: boolean }) {
  const { compare } = view;
  return (
    <div className="tv-ver">
      <section className="tv-sec" aria-labelledby="vH">
        <h1 id="vH" className="tv-h1">
          Verify it yourself
        </h1>
        <p className="tv-p">You can check Tutela in about 2 minutes. Here is what to look at.</p>
      </section>
      <section className="tv-sec" aria-labelledby="v2">
        <h2 id="v2" className="tv-h2">
          Verify in 2 minutes
        </h2>
        <ol className="tv-steps tv-plate">
          {view.steps.map((s) => (
            <li key={s} className="tv-step">
              <span>{s}</span>
            </li>
          ))}
        </ol>
        <a className="tv-link" href={view.contract.href}>
          Open the contract on Basescan
        </a>
      </section>
      <section className="tv-sec" aria-labelledby="v3">
        <h2 id="v3" className="tv-h2">
          With and without the guard
        </h2>
        <p className="tv-p">The same two price falls of 15%, on two copies of the same loan.</p>
        <div className="tv-two">
          <Case name="Without the guard" outcome={compare.without} tag={compare.forkLabel} blue={false} />
          <Case name="With the guard" outcome={compare.with} tag={compare.forkLabel} blue />
        </div>
        <p className="tv-small">{`Recorded at block ${compare.block.toLocaleString("en-US")} on ${compare.date}.`}</p>
        <p className="tv-hint">
          <b>1.00</b>
          <span>Health factor is how far a loan is from liquidation. Below 1.00, it can be liquidated.</span>
        </p>
      </section>
      <section className="tv-sec" aria-labelledby="v3b">
        <h2 id="v3b" className="tv-h2">
          A real liquidation
        </h2>
        <dl className="tv-rows">
          {realCaseFields().map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {realCaseSentences().map((s) => (
          <p key={s} className="tv-p">
            {s}
          </p>
        ))}
        <p className="tv-small">The figures marked {REPLAY_ESTIMATE} come from a replay of past liquidations. The debt, the stock and the time are in the transaction.</p>
        <a className="tv-link" href={realCaseLink().href}>
          {realCaseLink().label}
        </a>
      </section>
      <DrillReplay view={drill} startAtReceipt={startAtReceipt} />
      <LoanTestProof view={loanTestProofView()} />
      <section className="tv-sec" aria-labelledby="v5">
        <h2 id="v5" className="tv-h2">
          What the owner can and can&rsquo;t do
        </h2>
        <div className="tv-cc">
          <div>
            <h3>The owner can</h3>
            <ul>
              {view.ownerCan.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3>The owner can&rsquo;t</h3>
            <ul>
              {view.ownerCannot.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
      <section className="tv-sec" aria-labelledby="v6">
        <h2 id="v6" className="tv-h2">
          Known limits
        </h2>
        <dl className="tv-rows">
          {view.limits.map((l) => (
            <div key={l.label}>
              <dt>{l.label}</dt>
              <dd>{l.text}</dd>
            </div>
          ))}
        </dl>
      </section>
      {technicalHref === null ? null : (
        <section className="tv-gh" aria-label="Technical checks">
          <p className="tv-p">Tests, build details and every command are kept in one place.</p>
          <a className="tv-btn2" href={technicalHref}>
            Technical checks on GitHub
          </a>
        </section>
      )}
    </div>
  );
}
