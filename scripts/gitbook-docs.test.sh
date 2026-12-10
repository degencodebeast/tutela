#!/usr/bin/env bash
# Test: the GitBook folder is well formed. .gitbook.yaml names root ./gitbook/ with a readme and a summary, every
# link in gitbook/SUMMARY.md resolves to a file under gitbook/, and the pages hold no question id and no em dash.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
cfg="$root/.gitbook.yaml"
[ -f "$cfg" ] || bad ".gitbook.yaml is missing"
grep -Eq '^root: \./gitbook/?$' "$cfg" 2>/dev/null && ok "root is ./gitbook/" || bad "root is not ./gitbook/"
grep -Eq '^ *readme: README\.md$' "$cfg" 2>/dev/null && ok "readme is named" || bad "readme is not named"
grep -Eq '^ *summary: SUMMARY\.md$' "$cfg" 2>/dev/null && ok "summary is named" || bad "summary is not named"
[ -f "$root/gitbook/README.md" ] && ok "gitbook/README.md exists" || bad "gitbook/README.md is missing"
sum="$root/gitbook/SUMMARY.md"
if [ ! -f "$sum" ]; then bad "gitbook/SUMMARY.md is missing"; else
  n=0
  while IFS= read -r link; do
    n=$((n + 1))
    target="${link%%#*}"
    [ -f "$root/gitbook/$target" ] && ok "link resolves: $link" || bad "link does not resolve: $link"
  done < <(grep -Eo '\]\([^)]+\)' "$sum" | sed -E 's/^\]\(//; s/\)$//' | grep -Ev '^(https?:|#)')
  [ "$n" -ge 6 ] && ok "SUMMARY.md has $n links" || bad "SUMMARY.md has only $n links (need 6 or more)"
fi
# Every page file is listed in the summary.
if [ -f "$sum" ]; then
  for f in "$root"/gitbook/*.md; do
    b="$(basename "$f")"
    [ "$b" = SUMMARY.md ] && continue
    grep -Fq "($b" "$sum" && ok "$b is in the summary" || bad "$b is not in the summary"
  done
  if grep -Eq '—' "$root"/gitbook/*.md "$cfg" 2>/dev/null; then bad "an em dash is in the docs"; else ok "no em dash"; fi
  "$here/qid-scan.sh" < <(cat "$root"/gitbook/*.md) >/dev/null 2>&1 && ok "no question id" || bad "a question id is in the docs"
  # private paths are blocked by the repo's commit hook
fi
exit $fail
