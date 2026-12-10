import type { ReactNode } from "react";
import { FORK_BLOCK, FORK_NUMBERS_LABEL, MARKET_LABEL, RECEIPT_LABEL, type JudgeView } from "@/lib/judgeView";
import type { Segment } from "@/lib/readmeTable";
import { guardCompare } from "@/lib/guardCompare";
import { OWNER_POWERS, knownLimits } from "@/lib/limits";
import { guardLimits } from "@/lib/termsConfig";

function Cell({ segments, repoUrl }: { segments: Segment[]; repoUrl: string | undefined }): ReactNode {
  return (
    <>
      {segments.map((s, i) => {
        switch (s.t) {
          case "text":
            return <span key={i}>{s.v}</span>;
          case "code":
            return (
              <code key={i} className="mono">
                {s.v}
              </code>
            );
          case "external":
            return (
              <a key={i} href={s.href}>
                {s.label}
              </a>
            );
          case "file":
            // A repository file links only once the public repository address exists. Until then the path is plain text.
            return repoUrl === undefined ? (
              <code key={i} className="mono">
                {s.path}
              </code>
            ) : (
              <a key={i} href={`${repoUrl}/blob/main/${s.path}`}>
                {s.label}
              </a>
            );
          case "anchor":
            return <span key={i}>{s.label}</span>;
        }
      })}
    </>
  );
}

function Plate({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="t-judge-plate" role="region" tabIndex={0} aria-label={label}>
      {children}
    </div>
  );
}

function Numbers({ rows, repoUrl, label }: { rows: JudgeView["market"]; repoUrl: string | undefined; label: string }) {
  return (
    <Plate label={label}>
    <table className="t-judge-table">
      <thead>
        <tr>
          <th scope="col">Number</th>
          <th scope="col">Value</th>
          <th scope="col">Source</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.number}>
            <th scope="row">{r.number}</th>
            <td>{r.value}</td>
            <td>
              <Cell segments={r.source} repoUrl={repoUrl} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </Plate>
  );
}

/** The judge page body: the README's verify-it-yourself table and the measured numbers, each group under its label. */
export function JudgeContent({ view, repoUrl }: { view: JudgeView; repoUrl: string | undefined }) {
  const cmp = guardCompare();
  const outcomes = [
    { name: "With the guard", o: cmp.withGuard },
    { name: "Without the guard", o: cmp.withoutGuard },
  ];
  return (
    <>
      <h1 className="t-h1">Verify it yourself</h1>
      <p className="t-note">
        Every row is a command you can run or a link. Rows for mainnet say &quot;filled at mainnet deploy&quot; until the deploy.
      </p>
      <section aria-labelledby="quick" className="t-judge-sec">
        <h2 id="quick">Verify in 2 minutes</h2>
        <p className="t-note">Three checks that need no setup. The two mainnet checks say &quot;filled at mainnet deploy&quot; until the deploy.</p>
        <Plate label="Verify in 2 minutes">
        <table className="t-judge-table">
          <thead>
            <tr>
              <th scope="col">Check</th>
              <th scope="col">What to open</th>
              <th scope="col">What you should see</th>
              <th scope="col">About how long</th>
            </tr>
          </thead>
          <tbody>
            {view.quick.map((r) => (
              <tr key={r.check} data-quick-row>
                <th scope="row">{r.check}</th>
                <td>
                  <Cell segments={r.open} repoUrl={repoUrl} />
                </td>
                <td>{r.see}</td>
                <td>{r.time}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </Plate>
      </section>
      <section aria-labelledby="guard-compare" className="t-judge-sec">
        <h2 id="guard-compare">The same price fall, with and without the guard</h2>
        <p className="t-note">
          {cmp.forkLabel}: block {cmp.block.toLocaleString("en-US")}, recorded {cmp.date}. One run, one loan, two price falls of 15%.
        </p>
        <Plate label="The same price fall, with and without the guard">
        <table className="t-judge-table">
          <thead>
            <tr>
              <th scope="col">Case</th>
              <th scope="col">Health factor after the second fall</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {outcomes.map(({ name, o }) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{o.hf}</td>
                <td>{o.liquidated ? "Liquidated" : "Not liquidated"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </Plate>
        <p>{cmp.limit}</p>
      </section>
      <section aria-labelledby="demo-order" className="t-judge-sec">
        <h2 id="demo-order">Why the guard runs on any market day</h2>
        <p>{view.weekdayFact}</p>
      </section>
      <section aria-labelledby="verify" className="t-judge-sec">
        <h2 id="verify">The table</h2>
        <Plate label="The table">
        <table className="t-judge-table">
          <thead>
            <tr>
              <th scope="col">What</th>
              <th scope="col">Where or command</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {view.verify.map((r) => (
              <tr key={r.what} data-verify-row>
                <th scope="row">{r.what}</th>
                <td>
                  <Cell segments={r.where} repoUrl={repoUrl} />
                </td>
                <td>
                  <Cell segments={r.result} repoUrl={repoUrl} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </Plate>
      </section>
      <section aria-labelledby="measured" className="t-judge-sec">
        <h2 id="measured">Measured numbers</h2>
        <h3>{MARKET_LABEL}</h3>
        <Numbers rows={view.market} repoUrl={repoUrl} label={MARKET_LABEL} />
        <h3>
          {FORK_NUMBERS_LABEL}: block {FORK_BLOCK.toLocaleString("en-US")}, with a plain stand-in token at the stock address
        </h3>
        <Numbers rows={view.fork} repoUrl={repoUrl} label={FORK_NUMBERS_LABEL} />
        <p className="t-note">Pool caps come from one block. Pool liquidity moves.</p>
      </section>
      <section aria-labelledby="owner-limits" className="t-judge-sec">
        <h2 id="owner-limits">Owner powers and known limits</h2>
        <Plate label="Owner powers and known limits">
        <table className="t-judge-table t-judge-kv">
          <tbody>
            <tr>
              <th scope="row">Owner powers</th>
              <td>{OWNER_POWERS}</td>
            </tr>
            <tr>
              <th scope="row">Known limits</th>
              <td>
                <ul>
                  {knownLimits(guardLimits()).map((line) => (
                    <li key={line} data-limit-line>
                      {line}
                    </li>
                  ))}
                </ul>
              </td>
            </tr>
          </tbody>
        </table>
        </Plate>
      </section>
      <section aria-labelledby="receipts" className="t-judge-sec">
        <h2 id="receipts">Mainnet transactions</h2>
        <h3>{RECEIPT_LABEL}</h3>
        <p className="t-note">Every protect made by the builder or the Tutela team is labelled &quot;builder test&quot; and never counted as user traction.</p>
        <Plate label="Mainnet transactions">
        <table className="t-judge-table">
          <thead>
            <tr>
              <th scope="col">Transaction hash</th>
              <th scope="col">What it shows</th>
              <th scope="col">Builder Code suffix present</th>
            </tr>
          </thead>
          <tbody>
            {view.receipts.map((r) => (
              <tr key={r.what}>
                <td>
                  <Cell segments={r.hash} repoUrl={repoUrl} />
                </td>
                <td>{r.what}</td>
                <td>{r.suffix}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </Plate>
      </section>
    </>
  );
}
