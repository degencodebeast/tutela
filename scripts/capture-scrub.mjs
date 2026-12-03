#!/usr/bin/env node
// Usage: capture-scrub.mjs scrub|count <dir-or-file>...
//
//   scrub  rewrites every regular file under the paths with the same redaction as web/lib/redactCapture.ts (the fork source in
//          BASE_RPC_URL, its scheme-less form, its host, its key pieces, and any non-local URL). A zip is rewritten member by
//          member. Images and files with no change are left byte for byte. It never deletes a file.
//   count  looks for the fork source in every file and every zip member, as raw bytes, in any case: the value, its scheme-less
//          form, its host and its key pieces, plus the comma-separated needles in CAPTURE_EXTRA_NEEDLES (tests). It deletes
//          nothing, prints only "path: N hits" (never the matched text) and a total, and fails closed: an unreadable file or
//          zip, or no BASE_RPC_URL, is a failure. Exit 0 = no hit, 3 = a hit or an error, 2 = no source to look for.
//
// The source is read from the environment only, inside this process. It is never printed or written.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactSecrets } from "../web/lib/redactCapture.ts";
import { readZip, writeZip } from "../web/lib/zipScrub.ts";

const [mode, ...roots] = process.argv.slice(2);
if ((mode !== "scrub" && mode !== "count") || roots.length === 0) {
  console.error("usage: capture-scrub.mjs scrub|count <path>...");
  process.exit(2);
}
const source = process.env.BASE_RPC_URL ?? "";
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
// The fork log is still being appended to by the fork while a run ends, and scripts/fork-log-filter.sh already redacts it as it is written; the count still looks in it.
const LIVE = /(^|\/)anvil\.(log|fifo)$/;

function* files(p) {
  let st;
  try {
    st = lstatSync(p);
  } catch (err) {
    if (err.code === "ENOENT") return; // a folder this run did not make
    throw err;
  }
  if (st.isDirectory()) for (const name of readdirSync(p)) yield* files(path.join(p, name));
  else if (st.isFile()) yield p; // not a symlink, a fifo or a socket: reading one could block
}

let errors = 0;
const fail = (p, what) => {
  errors++;
  console.error(`${p}: ${what}`);
};

if (mode === "scrub") {
  const clean = (buf) => {
    const text = buf.toString("utf8");
    const out = redactSecrets(text, source);
    return out === text ? buf : Buffer.from(out);
  };
  let changed = 0;
  for (const root of roots) {
    for (const f of files(root)) {
      if (LIVE.test(f)) continue;
      try {
        const before = readFileSync(f);
        let after;
        if (/\.zip$/i.test(f)) {
          const members = readZip(before);
          let any = false;
          const next = members.map((m) => {
            const data = IMAGE.test(m.name) ? m.data : clean(m.data);
            if (data !== m.data) any = true;
            return { name: m.name, data };
          });
          after = any ? writeZip(next) : before;
        } else after = IMAGE.test(f) ? before : clean(before);
        if (after !== before) {
          writeFileSync(f, after);
          changed++;
        }
      } catch (err) {
        fail(f, `could not scrub: ${err.message}`);
      }
    }
  }
  console.log(`capture-scrub: ${changed} file(s) rewritten`);
  process.exit(errors ? 1 : 0);
}

// count
if (!source) {
  console.error("capture-count: BASE_RPC_URL is not set, so there is nothing to look for; the check fails closed");
  process.exit(2);
}
const bare = source.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "");
const host = bare.replace(/^[^@/]*@/, "").replace(/[/:?#].*$/, "");
const needles = new Set([source, bare, host, ...bare.split(/[/@:?#=&]/).filter((x) => x.length >= 8 && x.toLowerCase() !== host.toLowerCase()), ...(process.env.CAPTURE_EXTRA_NEEDLES ?? "").split(",")]
  .filter(Boolean)
  .map((n) => n.toLowerCase()));
const hits = (buf) => {
  const hay = buf.toString("latin1").toLowerCase();
  let n = 0;
  for (const needle of needles) {
    const nb = Buffer.from(needle, "utf8").toString("latin1");
    for (let at = hay.indexOf(nb); at >= 0; at = hay.indexOf(nb, at + nb.length)) n++;
  }
  return n;
};
let total = 0;
for (const root of roots) {
  for (const f of files(root)) {
    try {
      const buf = readFileSync(f);
      const n = hits(buf);
      if (n) console.log(`${f}: ${n} hits`);
      total += n;
      if (/\.zip$/i.test(f)) {
        for (const m of readZip(buf)) {
          const k = hits(m.data);
          if (k) console.log(`${f} member ${m.name}: ${k} hits`);
          total += k;
        }
      }
    } catch (err) {
      fail(f, `could not be read: ${err.message}`);
    }
  }
}
console.log(`capture-count: ${total} hits, ${errors} error(s)`);
process.exit(total || errors ? 3 : 0);
