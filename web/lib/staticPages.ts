import { footerLinks, GITHUB_URL, US_LINE } from "./footerData";
import type { GuardNote } from "./guardNote";
import type { BlockReason } from "./siteBlock";

/** Self-contained HTML for the region page and the Terms page: inline CSS, no scripts, no build assets. */

const CSS = `
:root{--bg:#FFFFFF;--panel:#DEE1E7;--well:#FFFFFF;--edge:#0A0B0D;--shadow:#B1B7C3;--keyShadow:#B1B7C3;--ink:#0A0B0D;--ink2:#5B616E;--line:#DEE1E7;--line2:#B1B7C3;--focus:#0A0B0D;--hover:#0000FF}
@media (prefers-color-scheme:dark){:root{--bg:#0A0B0D;--panel:#1E2025;--well:#0A0B0D;--edge:#5B616E;--shadow:#000000;--keyShadow:#A0A6B1;--ink:#FFFFFF;--ink2:#B1B7C3;--line:#32353D;--line2:#32353D;--focus:#FFFFFF;--hover:#4684FF}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:Overpass,system-ui,sans-serif;font-variant-numeric:tabular-nums;line-height:1.5;min-height:100vh}
header,main{display:block;width:100%;max-width:1328px;margin:0 auto;padding-left:16px;padding-right:16px}
header{padding-top:8px}
footer{width:100%;max-width:1328px;margin:0 auto;padding-left:16px;padding-right:16px;border-top:2px solid var(--edge);padding-top:12px;padding-bottom:32px;font-size:15px;display:flex;flex-wrap:wrap;align-items:center;gap:0 24px}
footer p{margin:0;font-size:15px}
footer a{display:inline-flex;align-items:center;min-height:44px;font-weight:700;text-decoration:none}
footer a:hover{text-decoration:underline}
footer .built{font-weight:700}
footer .us{flex:1 1 100%;color:var(--ink2)}
.mark{display:inline-flex;align-items:center;min-height:44px;font-weight:900;font-size:26px;letter-spacing:-0.01em}
a.mark{color:var(--ink);text-decoration:none}
main{padding-top:14px;padding-bottom:48px;display:grid;gap:32px;align-content:start}
.text{max-width:760px}
h1{font-size:28px;font-weight:900;line-height:1.1;letter-spacing:-0.01em;margin:0 0 16px}
h2{font-size:22px;font-weight:900;line-height:1.15;margin:0 0 12px}
p,li{font-size:16px;line-height:1.55}
p{margin:0 0 12px}
.after{margin-top:28px}
a{color:var(--ink);text-decoration:underline}
a:hover{color:var(--hover)}
a:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
code{font-family:"Overpass Mono",ui-monospace,monospace;font-size:14px;overflow-wrap:anywhere}
.plate{position:relative;background:var(--panel);border:2px solid var(--edge);border-radius:22px;box-shadow:0 8px 0 var(--shadow);padding:30px 18px}
.plate>div{max-width:760px}
.screw{position:absolute;width:12px;height:12px;border-radius:50%;border:2px solid var(--edge);background:var(--well)}
.s1{left:10px;top:10px}.s2{right:10px;top:10px}.s3{left:10px;bottom:10px}.s4{right:10px;bottom:10px}
ol{list-style:none;margin:0 0 12px;padding:0;counter-reset:s}
ol>li{counter-increment:s;position:relative;padding:16px 0 16px 58px;border-top:1px solid var(--line2)}
ol>li:first-child{border-top:0}
ol>li::before{content:counter(s);position:absolute;left:0;top:14px;display:grid;place-items:center;width:40px;height:40px;background:#FFFFFF;color:#0A0B0D;border:2px solid #0A0B0D;border-radius:9px;font-weight:900;font-size:18px;box-shadow:0 4px 0 var(--keyShadow)}
ul{padding-left:24px}
.text ul{list-style:none;padding:0;margin:0;display:grid;gap:10px}
.text ul li{display:flex;gap:12px;align-items:baseline;font-size:17px;line-height:1.5}
.text ul li::before{content:"";flex:none;width:10px;height:10px;border-radius:2px;background:var(--ink);transform:translateY(-2px)}
ol ul{list-style:disc;display:block;padding-left:24px;margin:8px 0 0}
ol ul li{display:list-item;font-size:16px}
ol ul li::before{content:none}
table{border-collapse:collapse;margin:8px 0 16px;background:var(--well)}
th,td{border:1px solid var(--line2);padding:4px 12px;text-align:left;font-size:16px}
@media (min-width:720px){header,main,footer{padding-left:56px;padding-right:56px}header{padding-top:14px}main{padding-top:20px}h1{font-size:40px}.plate{padding:32px}}
`;

/** The same footer items as the app footer, as plain text and links with no script and no image. */
export function staticFooterHtml(github: string = GITHUB_URL): string {
  const links = footerLinks(github)
    .filter((l) => l.label !== "Docs") // a blocked visitor would meet the region block on /docs
    .map((l) => `<a href="${l.href}">${l.label}</a>`).join("\n");
  return `<footer><p class="built">Built on Base</p>\n${links}\n<p class="us">${US_LINE}</p></footer>`;
}

/** The link preview tags of the region page: what a post's card shows when a preview bot asks for the site from a closed region. */
const PREVIEW_TAGS = `<meta property="og:type" content="website"><meta property="og:site_name" content="Tutela"><meta property="og:title" content="Tutela">
<meta property="og:description" content="A circuit breaker for your stock loan."><meta property="og:image" content="https://usetutela.xyz/og.png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Tutela"><meta name="twitter:description" content="A circuit breaker for your stock loan."><meta name="twitter:image" content="https://usetutela.xyz/og.png">`;

function document(title: string, body: string, head = ""): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>${head}<style>${CSS}</style></head>
<body><header><a class="mark" href="/">Tutela</a></header><main>${body}</main>${staticFooterHtml()}</body></html>`;
}

const REGION_TITLE = "Tutela is not available in your region";

/** Aave's Taker position manager and the stock spoke on Base: the guard-off call goes to the first and names the second. */
const TAKER = "0x8481204E528735aF2F3391AD98f36E757A56D695";
const SPOKE = "0x17905Db0e4A3514467539956c084180616AE7B8D";
const RESERVE_IDS: ReadonlyArray<readonly [string, number]> = [
  ["AAPLc", 0], ["AMZNc", 1], ["GOOGLc", 2], ["METAc", 3], ["MSFTc", 4], ["NVDAc", 5], ["TSLAc", 6], ["SPCXc", 8],
];

/** The stocks of the market, in reserve order, for pages that list them. */
export const STOCK_SYMBOLS: readonly string[] = RESERVE_IDS.map(([symbol]) => symbol);

/**
 * The no-site guard-off steps: one call from the borrower's wallet that sets the guard's withdraw allowance to 0, after
 * which every protect is refused (fork test: test_guardOffWithNoSite_takerApproveWithdrawZero_protectIsRefused).
 * `guard` says what is known about the mainnet guard address; the spender text is true for each case.
 */
function guardOffSteps(guard: GuardNote): string {
  const spender = {
    mainnet: () => `<code>${assertAddress(guard)}</code>`,
    none: () => "<strong>Not live on Base yet.</strong> The guard is not on Base yet, so there is nothing to turn off. Its address appears here after launch.",
    fork: () => "<strong>Test run.</strong> This is a test run on a copy of Base, not real money. The live Base guard address is not shown here.",
    unreadable: () => "<strong>The address could not be read.</strong> Reload the page later. The guard may be on Base, so do not take this as a sign that none exists.",
  }[guard.kind]();
  const rows = RESERVE_IDS.map(([stock, id]) => `<tr><td>${stock}</td><td>${id}</td></tr>`).join("\n");
  return `<section class="plate" aria-labelledby="off"><span class="screw s1" aria-hidden="true"></span><span class="screw s2" aria-hidden="true"></span><span class="screw s3" aria-hidden="true"></span><span class="screw s4" aria-hidden="true"></span><div>
<h2 id="off">Turn the guard off without this site</h2>
<p>The region block covers this site, not Base. If you have a guard, you can turn it off with one transaction from the wallet that holds the loan, for example on Basescan. Once off, the guard cannot touch your stock, and every protect is refused.</p>
<ol>
<li>Contract: Aave's TakerPositionManager on Base, <code>${TAKER}</code>.</li>
<li>Function: <code>approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount)</code>.</li>
<li>Values to enter:
<ul>
<li><code>spoke</code> (Aave's stock market): <code>${SPOKE}</code></li>
<li><code>reserveId</code>: the number of your guarded stock, from the table below</li>
<li><code>spender</code> (the guard): ${spender}</li>
<li><code>amount</code>: <code>0</code></li>
</ul></li>
</ol>
<table>
<thead><tr><th>Stock</th><th>Stock number (reserveId)</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<p>Your rule stays saved in the guard, but with a guard limit of 0 it cannot act. Do not use <code>setUserPositionManager</code> to remove the TakerPositionManager for this: other apps that use it for your loan stop working too.</p>
</div></section>`;
}

function assertAddress(note: GuardNote): string {
  if (note.kind !== "mainnet" || !/^0x[0-9a-fA-F]{40}$/.test(note.guard)) throw new Error("the guard must be an address");
  return note.guard;
}

/** The "unconfirmed" texts never claim the visitor is in a closed place. */
export function regionPageHtml(reason: BlockReason, guard: GuardNote): string {
  const lead = {
    unconfirmed:
      "<h1>We could not confirm your location</h1>\n<p>Tutela is not available in your region unless we can confirm where you are. Reload the page, or turn off a VPN or proxy, and try again.</p>",
    "region-unconfirmed":
      "<h1>We could not confirm your region</h1>\n<p>Tutela is not available in some regions of your country, and we could not read yours. Reload the page, or turn off a VPN or proxy, and try again.</p>",
    closed: `<h1>${REGION_TITLE}</h1>\n<p>This site is closed to visitors in the United States and in OFAC-sanctioned countries and regions.</p>`,
  }[reason];
  return document(
    REGION_TITLE,
    `<div class="text">${lead}
<p>Read the <a href="/terms">Terms</a>.</p></div>
${guardOffSteps(guard)}`,
    PREVIEW_TAGS,
  );
}

/** The highest values the guard code can reach, in basis points. One shared file: docs/guard-limits.json. */
export type GuardLimits = { bandCeilingBps: number; feeBps: number; tipMaxBps: number };

export type TermsInput = { basescanUrl: string; limits: GuardLimits };

/** 250 gives "2.5", 10 gives "0.1", 200 gives "2". */
function percent(bps: number): string {
  return String(bps / 100);
}

export function termsPageHtml({ basescanUrl, limits }: TermsInput): string {
  const lines = [
    "People in the United States, and in OFAC-sanctioned countries and regions, may not use this site.",
    "Tutela is not insurance.",
    "Tutela gives no guarantee.",
    "The contracts are unaudited.",
    `The guard can sell part of your stock to repay your loan, only within the rule you set. Each protect may sell up to ${percent(limits.bandCeilingBps)}% below the market price, charges a fee of at most ${percent(limits.feeBps)}% of the amount repaid, and pays a tip of at most ${percent(limits.tipMaxBps)}% of the amount repaid to whoever runs protect. The setup screen shows your exact numbers before you sign.`,
    "The guard can fail to act, for example if Aave pauses a stock or a price is too old. Your loan can still be liquidated.",
    "You can turn the guard off at any time.",
    "Nothing on this site is financial advice. You use it at your own risk.",
    "You keep your own assets. Tutela never holds your keys.",
    "The region block covers this site, not Base.",
  ];
  return document(
    "Tutela Terms",
    `<article class="text"><h1>Terms</h1>
<ul>
${lines.map((l) => `<li>${l}</li>`).join("\n")}
</ul>
<p class="after"><a href="${basescanUrl}">Basescan</a> shows the contracts on Base.</p>
<p><a href="/">Home</a></p></article>`,
  );
}

export function htmlResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
