import type { BlockReason } from "./siteBlock";

/** Self-contained HTML for the region page and the Terms page: inline CSS, no scripts, no build assets. */

const CSS = `
:root{--bg:#FFFFFF;--ink:#0A0B0D;--ink2:#5B616E;--line:#DEE1E7;--focus:#0A0B0D;--hover:#0000FF;--tag-bg:#0A0B0D;--tag-ink:#FFFFFF}
@media (prefers-color-scheme:dark){:root{--bg:#0A0B0D;--ink:#FFFFFF;--ink2:#B1B7C3;--line:#32353D;--focus:#FFFFFF;--hover:#4684FF;--tag-bg:#FFFFFF;--tag-ink:#0A0B0D}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:Overpass,system-ui,sans-serif;font-variant-numeric:tabular-nums;line-height:1.5}
main{max-width:720px;margin:0 auto;padding:32px 16px}
h1{font-size:28px;font-weight:800;margin:0 0 16px}
h2{font-size:22px;font-weight:700;margin:32px 0 8px}
p,li{font-size:16px}
ol,ul{padding-left:24px}
a{color:var(--ink);text-decoration:underline}
a:hover{color:var(--hover)}
a:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.tag{display:inline-block;background:var(--tag-bg);color:var(--tag-ink);font-weight:700;font-size:14px;padding:2px 8px;margin:0 0 16px}
.note{border:2px solid var(--ink);padding:12px 16px;margin:24px 0}
@media (min-width:720px){main{padding:56px 32px}h1{font-size:34px}}
`;

function document(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title><style>${CSS}</style></head>
<body><main>${body}</main></body></html>`;
}

const REGION_TITLE = "Tutela is not available in your region";

/** The "unconfirmed" texts never claim the visitor is in a closed place. */
export function regionPageHtml(reason: BlockReason): string {
  const lead = {
    unconfirmed:
      "<h1>We could not confirm your location</h1>\n<p>Tutela is not available in your region unless we can confirm where you are. Reload the page, or turn off a VPN or proxy, and try again.</p>",
    "region-unconfirmed":
      "<h1>We could not confirm your region</h1>\n<p>Tutela is not available in some regions of your country, and we could not read yours. Reload the page, or turn off a VPN or proxy, and try again.</p>",
    closed: `<h1>${REGION_TITLE}</h1>\n<p>This site is closed to visitors in the United States and in OFAC-sanctioned countries and regions.</p>`,
  }[reason];
  return document(
    REGION_TITLE,
    `${lead}
<p>Read the <a href="/terms">Terms</a>.</p>
<h2>Turn the guard off without this site</h2>
<p>The block covers this site, not the chain. If you have a guard, you can turn it off with a direct wallet call.</p>
<p class="note"><strong>Placeholder.</strong> The exact steps are not written yet. A later ticket adds them from the fork test. Do not follow any other steps for this.</p>`,
  );
}

export function termsPageHtml(): string {
  return document(
    "Tutela Terms",
    `<h1>Terms</h1>
<p class="tag">Draft for builder review before deploy</p>
<ul>
<li>People in the United States, and in OFAC-sanctioned countries and regions, may not use this site.</li>
<li>Tutela is not insurance.</li>
<li>Tutela gives no guarantee.</li>
<li>The contracts are unaudited.</li>
<li>You keep your own assets. Tutela never holds your keys.</li>
<li>The block covers this site, not the chain.</li>
</ul>
<p><a href="https://basescan.org">Basescan</a> shows the contracts on the chain.</p>
<p><a href="/region">Back</a></p>`,
  );
}

export function htmlResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
