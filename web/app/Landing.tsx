import type { ReactNode } from "react";
import type { DrillView } from "@/lib/drillView";
import { controlPoints, GITHUB_URL, landingReplay, STOCKS } from "@/lib/landing";
import { mainnetLinks } from "@/lib/judgeLinks";
import type { JudgeSources } from "@/lib/judgeSources";
import { REPLAY_ESTIMATE, realCaseFields, realCaseLink, realCaseSentences } from "@/lib/realCase";
import { guardLimits } from "@/lib/termsConfig";
import { DrillReplay } from "./judge/DrillReplay";
import "./landing.css";

const SCREWS = (
  <>
    <span aria-hidden="true" className="tl-screw tl-s1" />
    <span aria-hidden="true" className="tl-screw tl-s2" />
    <span aria-hidden="true" className="tl-screw tl-s3" />
    <span aria-hidden="true" className="tl-screw tl-s4" />
  </>
);

// One path for every price chart: a fall that crosses the dashed trigger line at the dot.
const FALL = "M0 34 L48 42 L92 30 L140 46 L186 40 L222 58 L246 92 L262 104 L284 122 L318 128 L356 124 L400 130";

function Chart({ trigger, animate }: { trigger: boolean; animate?: boolean }) {
  return (
    <div className="tl-chart" aria-hidden="true">
      <svg viewBox="0 0 400 150" preserveAspectRatio="none">
        {trigger ? <line x1="0" y1="104" x2="400" y2="104" stroke="var(--ink2)" strokeWidth="2" strokeDasharray="6 6" vectorEffect="non-scaling-stroke" /> : null}
        <path className={animate ? "tl-line" : undefined} pathLength={1} d={FALL} fill="none" stroke="var(--ink)" strokeWidth="4" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {trigger ? (
        <>
          <span className="tl-dot" />
          <span className="tl-trigL">your trigger</span>
        </>
      ) : null}
    </div>
  );
}

function PriceWell({ animate, trigger }: { animate?: boolean; trigger: boolean }) {
  return (
    <div className="tl-well">
      <div className="tl-wellTop">
        <span className="tl-lbl">Stock price</span>
        <span className="tl-tag">illustration</span>
      </div>
      <Chart trigger={trigger} animate={animate} />
    </div>
  );
}

/** A picture of the On and Off keys. It is not a control: hidden from assistive technology, no pointer, not focusable. */
function SwitchPicture({ className, animate }: { className?: string; animate?: boolean }) {
  return (
    <div className={className ? `tl-switch ${className}` : "tl-switch"} aria-hidden="true">
      <span className={animate ? "tl-kUp tl-key" : "tl-kUp"}>On</span>
      <span className="tl-kFlat">Off</span>
    </div>
  );
}

function Hero({ forkLabel }: { forkLabel: ReactNode }) {
  return (
    <section className="tl-wrap tl-hero" aria-labelledby="h1">
      <div className="tl-heroT">
        <h1 id="h1" className="tl-h1">
          A circuit breaker for your stock loan.
        </h1>
        <p className="tl-sub">Tutela repays part of your stock loan on Base before a liquidator takes a bigger piece.</p>
        <div className="tl-heroCta">
          <div className="tl-btns">
            <a className="tl-btn1" href="#check">
              Check a loan
            </a>
            <a className="tl-btn2" href="#check">
              Set up a guard
            </a>
          </div>
          <p className="tl-note">Checking is free. No wallet needed.</p>
          {forkLabel}
        </div>
      </div>
      <div className="tl-plate tl-heroPic tl-run" role="img" aria-label="Sample illustration. The stock price falls to the trigger. Tutela steps in, and the loan's health factor climbs back from 1.13 to 1.25.">
        {SCREWS}
        <div className="tl-well">
          <div className="tl-wellTop">
            <span className="tl-lbl">Health factor</span>
            <span className="tl-tag">sample data</span>
          </div>
          <div className="tl-hfRow">
            <div className="tl-stack tl-hf tl-blue">
              <span className="tl-n1">1.20</span>
              <span className="tl-n2">1.13</span>
              <span className="tl-n3">1.25</span>
            </div>
            <div className="tl-stack">
              <span className="tl-st tl-st-near tl-n1">
                <span className="tl-i-near" />
                Near trigger
              </span>
              <span className="tl-st tl-st-under tl-n2">
                <span className="tl-i-under" />
                Under trigger
              </span>
              <span className="tl-st tl-st-ok tl-n3">
                <span className="tl-i-ok" />
                Healthy
              </span>
            </div>
          </div>
          <span className="tl-small">Liquidation at 1.00. Trigger at 1.15.</span>
        </div>
        <div className="tl-heroRow">
          <PriceWell animate trigger />
          <div className="tl-heroSwBox">
            <SwitchPicture className="tl-heroSw" animate />
            <span className="tl-cap" />
          </div>
        </div>
        <p className="tl-stepped">Tutela stepped in: it sold a little stock and repaid part of the loan.</p>
      </div>
    </section>
  );
}

function Problem() {
  const replay = landingReplay();
  return (
    <section id="problem" className="tl-wrap tl-sec" aria-labelledby="h-problem">
      <div className="tl-twoHead">
        <h2 id="h-problem" className="tl-h2">
          The same price fall, twice.
        </h2>
        <p className="tl-lead">One loan had Tutela. One did not.</p>
      </div>
      <div className="tl-two">
        <div className="tl-plate tl-case">
          {SCREWS}
          <div className="tl-caseH">
            <strong>Without Tutela</strong>
          </div>
          <PriceWell trigger={false} />
          {replay ? <ReplayWell value={replay.withoutGuard} blue={false} status="under" /> : null}
        </div>
        <div className="tl-plate tl-case">
          {SCREWS}
          <div className="tl-caseH">
            <strong>With Tutela</strong>
          </div>
          <PriceWell trigger />
          {replay ? <ReplayWell value={replay.withGuard} blue status="ok" /> : null}
        </div>
      </div>
      <p className="tl-hint">
        <b>1.00</b>
        <span>Health factor is how far your loan is from liquidation. Below 1.00, it can be liquidated.</span>
      </p>
    </section>
  );
}

/** A replay health factor from the recorded run, tagged as a replay on a copy of Base. */
function ReplayWell({ value, blue, status }: { value: string; blue: boolean; status: "under" | "ok" }) {
  return (
    <div className="tl-well">
      <div className="tl-wellTop">
        <span className="tl-lbl">Health factor</span>
        <span className="tl-tag">replay on a copy of Base</span>
      </div>
      <div className="tl-hfRow">
        <span className={blue ? "tl-hf tl-blue" : "tl-hf"}>{value}</span>
        {status === "under" ? (
          <span className="tl-st tl-st-under">
            <span className="tl-i-under" />
            Liquidated
          </span>
        ) : (
          <span className="tl-st tl-st-ok">
            <span className="tl-i-ok" />
            Still open
          </span>
        )}
      </div>
    </div>
  );
}

/** One real liquidation, shown with its replay estimate. Every figure comes from web/lib/realCase.ts. */
function RealCase() {
  const link = realCaseLink();
  return (
    <section id="real" className="tl-wrap tl-sec" aria-labelledby="h-real">
      <div className="tl-twoHead">
        <h2 id="h-real" className="tl-h2">
          A real loan that was liquidated.
        </h2>
        <p className="tl-lead">What happened on Base mainnet, and what a guard would have cost.</p>
      </div>
      <div className="tl-plate tl-real">
        {SCREWS}
        <div className="tl-wellTop">
          <strong>Liquidation on Base</strong>
          <span className="tl-tag">{REPLAY_ESTIMATE}</span>
        </div>
        <dl className="tl-fields">
          {realCaseFields().map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {realCaseSentences().map((s) => (
          <p key={s} className="tl-realP">
            {s}
          </p>
        ))}
        <a className="tl-more" href={link.href}>
          {link.label}
        </a>
      </div>
    </section>
  );
}

/** The recorded test run, stepped on the page itself. The same component and recording as the Verify page: no wallet, no chain call. */
function Replay({ drill }: { drill: DrillView }) {
  return <DrillReplay view={drill} sectionClassName="tl-wrap tl-sec tv-sec tl-replay" headingClassName="tl-h2" />;
}

function How() {
  return (
    <section id="how" className="tl-wrap tl-sec" aria-labelledby="h-how">
      <h2 id="h-how" className="tl-h2">
        How it works
      </h2>
      <ol className="tl-plate tl-steps">
        {SCREWS}
        <li className="tl-step">
          <span className="tl-num" aria-hidden="true">
            1
          </span>
          <h3>Pick your trigger.</h3>
          <p>Choose the health factor where Tutela may step in, and the most stock it may sell.</p>
        </li>
        <li className="tl-step">
          <span className="tl-num" aria-hidden="true">
            2
          </span>
          <h3>We watch the price.</h3>
          <p>Tutela keeps checking your loan as the stock price moves.</p>
        </li>
        <li className="tl-step">
          <span className="tl-num" aria-hidden="true">
            3
          </span>
          <h3>Tutela steps in.</h3>
          <p>If your loan falls under your trigger, it sells a little stock, repays part of the loan and puts the unsold stock back.</p>
        </li>
      </ol>
    </section>
  );
}

// The sample receipt: before 1.13, trigger 1.15, after 1.25 on a rail from 1.00 to 1.60.
const FIELDS: [string, string][] = [
  ["Repaid", "461.95 USDC"],
  ["Stock sold", "2.58012208 NVDAc"],
  ["Stock put back", "0.03055982 NVDAc"],
  ["Fee", "0.461950 USDC"],
  ["Health factor before", "1.13"],
  ["Health factor after", "1.25"],
];

function Receipt() {
  return (
    <section id="receipt" className="tl-wrap tl-sec tl-rec" aria-labelledby="h-rec">
      <div className="tl-recT">
        <h2 id="h-rec" className="tl-h2">
          Every protect leaves a receipt.
        </h2>
        <p className="tl-lead">It shows what Tutela sold, what it repaid, what it put back and where your loan ended up.</p>
      </div>
      <article className="tl-receipt" aria-label="Protect receipt, sample data">
        <div className="tl-recTop">
          <strong>Protect receipt</strong>
          <span aria-hidden="true" className="tl-hole" />
          <span className="tl-tag">sample data</span>
        </div>
        <div className="tl-recBody">
          <div className="tl-ba">
            <div className="tl-before">
              <span>Health factor before</span>
              <span>1.13</span>
            </div>
            <div className="tl-after">
              <span>Health factor after</span>
              <span>1.25</span>
            </div>
          </div>
          <div className="tl-rail" role="img" aria-label="Rail from 1.00 to 1.60. Before, 1.13, under the trigger, 1.15. After, 1.25.">
            <span className="tl-rtxt" style={{ left: "calc(41.67% - 11px)", top: 0 }}>
              after 1.25
            </span>
            <div style={{ left: 0, right: 0, top: 24, height: 12, background: "var(--slot)", borderRadius: 6, overflow: "hidden" }}>
              <span style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "25%", background: "repeating-linear-gradient(135deg,#FFFFFF 0 3px,#0A0B0D 3px 7px)" }} />
            </div>
            <span style={{ left: "25%", top: 18, width: 8, height: 24, marginLeft: -4, background: "var(--ink)", borderRadius: 2 }} />
            <span style={{ left: "21.67%", top: 17, width: 16, height: 26, marginLeft: -8, background: "#5B616E", border: "2px solid #FFFFFF", borderRadius: 5 }} />
            <span style={{ left: "41.67%", top: 15, width: 22, height: 30, marginLeft: -11, background: "var(--well)", border: "3px solid var(--edge2)", borderRadius: 7, boxShadow: "0 3px 0 var(--shadow)" }} />
            <span className="tl-rtxt" style={{ left: 0, top: 50 }}>
              before 1.13
            </span>
            <span className="tl-rtxt2 tl-railTrig" style={{ left: "calc(25% + 12px)", top: 50 }}>
              trigger 1.15
            </span>
            <span className="tl-rtxt2" style={{ right: 0, top: 50 }}>
              1.60
            </span>
          </div>
          <dl className="tl-fields">
            {FIELDS.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <a className="tl-more" href="/judge?drill=receipt#drill">
            See a full receipt
          </a>
        </div>
      </article>
    </section>
  );
}

function Control() {
  return (
    <section id="control" className="tl-wrap tl-sec tl-ctl" aria-labelledby="h-ctl">
      <div>
        <h2 id="h-ctl" className="tl-h2">
          You stay in control.
        </h2>
        <ul className="tl-points">
          {controlPoints(guardLimits()).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
      <div className="tl-plate tl-ctlPic" aria-hidden="true">
        {SCREWS}
        <SwitchPicture />
        <strong className="tl-cap" />
      </div>
    </section>
  );
}

function Stocks() {
  return (
    <section id="stocks" className="tl-wrap tl-sec" aria-labelledby="h-stocks">
      <h2 id="h-stocks" className="tl-h2">
        Stocks it works with
      </h2>
      <ul className="tl-tickers" aria-label="Stock tokens">
        {STOCKS.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
    </section>
  );
}

function Limits() {
  return (
    <section id="limits" className="tl-wrap tl-sec" aria-labelledby="h-lim">
      <h2 id="h-lim" className="tl-h2">
        What it can’t do
      </h2>
      <ul className="tl-limits">
        <li>It can’t save every loan.</li>
        <li>A very sudden fall can be too fast for it.</li>
        <li>It pauses for part of the weekend, when stock prices stop updating.</li>
      </ul>
    </section>
  );
}

function Verify({ live, contractHref }: { live: boolean; contractHref: string | null }) {
  const tests = /^https:\/\/\S+$/.test(GITHUB_URL) ? `${GITHUB_URL.replace(/\/+$/, "")}/tree/main/contracts/test` : null;
  return (
    <section id="verify" className="tl-wrap tl-sec" aria-labelledby="h-ver">
      <div className="tl-ver">
        <div>
          <h2 id="h-ver" className="tl-h2">
            Check it yourself.
          </h2>
          {live ? (
            <span className="tl-live">
              <img className="light-only" src="/assets/base-square-blue.png" alt="" width={18} height={18} />
              <img className="dark-only" src="/assets/base-square-white.png" alt="" width={18} height={18} />
              Live on Base.
            </span>
          ) : null}
        </div>
        <div className="tl-btns">
          {contractHref ? (
            <a className="tl-btn2" href={contractHref}>
              Read the contract
            </a>
          ) : null}
          {tests ? (
            <a className="tl-btn2" href={tests}>
              See the tests
            </a>
          ) : null}
          <a className="tl-btn2" href="/judge#drill">
            Replay it on the Verify page
          </a>
        </div>
      </div>
    </section>
  );
}

function LastCall({ action }: { action: string }) {
  return (
    <section id="check" className="tl-wrap tl-sec" aria-labelledby="h-check">
      <div className="tl-plate tl-last">
        {SCREWS}
        <h2 id="h-check" className="tl-h2">
          Paste a Base wallet address.
        </h2>
        <form className="tl-form" action={action} method="get">
          <label className="tl-lbl" htmlFor="address">
            Wallet address
          </label>
          <div className="tl-field">
            <input id="address" name="address" placeholder="0x..." required pattern="0x[0-9a-fA-F]{40}" autoComplete="off" spellCheck={false} />
            <button className="tl-btn1" type="submit">
              Check a loan
            </button>
          </div>
          <p className="tl-note">Checking is free. No wallet needed.</p>
        </form>
      </div>
    </section>
  );
}

/** The start page body. `live` and `contractHref` are true only on a mainnet config with a deployed guard. */
export function Landing({ formAction, mode, sources, forkLabel, drill }: { formAction: string; mode: "fork" | "mainnet"; sources: JudgeSources; forkLabel: ReactNode; drill: DrillView }) {
  const contract = mainnetLinks(sources).source;
  return (
    <main id="top">
      <Hero forkLabel={forkLabel} />
      <Problem />
      <RealCase />
      <Replay drill={drill} />
      <How />
      <Receipt />
      <Control />
      <Stocks />
      <Limits />
      <Verify live={mode === "mainnet" && contract !== null} contractHref={contract?.href ?? null} />
      <LastCall action={formAction} />
    </main>
  );
}
