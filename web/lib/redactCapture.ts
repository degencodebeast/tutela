/**
 * Removes the fork source from text that a failing e2e test writes to disk: the exact value of the source URL, the same
 * value without its scheme, its host with whatever follows it (a path, a key, a port), in any case, and any other URL whose
 * host is not 127.0.0.1 or localhost. `source` is read from the environment by the caller and never printed or stored here.
 * Same rules as scripts/fork-log-filter.sh.
 */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function redactSecrets(text: string, source: string): string {
  let out = text;
  if (source) {
    const bare = source.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "");
    const host = bare.replace(/^[^@/]*@/, "").replace(/[/:?#].*$/, "");
    for (const v of [source, bare]) if (v) out = out.replace(new RegExp(escape(v), "gi"), "<redacted>");
    if (host) out = out.replace(new RegExp(`${escape(host)}[^\\s"',)]*`, "gi"), "<redacted>");
    // A key that appears alone: every piece of the value after the host that is long enough to be one.
    for (const piece of bare.replace(/^[^@/]*@/, (m) => `${m}/`).split(/[/@:?#=&]/)) {
      if (piece.length >= 8 && piece.toLowerCase() !== host.toLowerCase()) out = out.replace(new RegExp(escape(piece), "gi"), "<redacted>");
    }
  }
  // Any URL (its slashes may be escaped) unless its host is exactly 127.0.0.1 or localhost, with an optional port, then a path or the end.
  return out.replace(/(?:https?|wss?):(?:\\?\/){2}(?!(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\\?\/|[\s"',)\\]|$))(?:\\\/|[^\s"',)\\])+/gi, "<redacted>");
}
