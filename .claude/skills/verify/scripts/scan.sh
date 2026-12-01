#!/usr/bin/env bash
# Scan a folder (default: this skill) for secrets, RPC URLs, workspace paths and private names.
# Exit 0 = 0 hits, exit 1 = hits or the scan could not run.
# Generic patterns live here. Private names are read at run time from the pattern file
# (default: the git-excluded commit hook file, line PATTERN='...'), so they are never in a public file.
set -uo pipefail
root="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
pattern_file="${SCAN_PATTERN_FILE:-$(git rev-parse --git-common-dir 2>/dev/null)/hooks/private-scan.sh}"

if [ ! -d "$root" ]; then echo "scan: not a folder: $root" >&2; exit 1; fi
if [ ! -r "$pattern_file" ]; then
  echo "scan: private pattern file missing, cannot check private names: $pattern_file" >&2
  exit 1
fi
private="$(sed -n "s/^PATTERN='\(.*\)'\$/\1/p" "$pattern_file" | head -1)"
if [ -z "$private" ]; then echo "scan: no PATTERN line in $pattern_file" >&2; exit 1; fi

token_index=4   # position of the URL-token pattern in the list below
patterns=(
  '(^|[^0-9a-zA-Z])(0x)?[0-9a-fA-F]{64}($|[^0-9a-zA-Z])'          # key or hash, with or without 0x
  "$private"                                                       # private names, from the pattern file
  '(https?|wss?)://[^ "<>]*(quiknode|alchemy|infura|ankr|drpc|blastapi|tenderly|coinbase)'  # provider RPC URL
  '(https?|wss?)://[^ "<>/]+/([^ "<>]*/)?[A-Za-z0-9_-]{16,}'       # URL with a long path token
  '/[U]sers/|/[h]ome/[a-z]|/pri[v]ate/|(^|[ "'"'"'(=])~/'          # workspace and scratch paths
  'BASE_RPC_UR[L]["'"'"']?[[:space:]]*[=:][[:space:]]*["'"'"']?(https?|wss?)'  # a set RPC value
  '[m]nemonic|[k]eystore|BEGIN [A-Z ]*PRIVATE KEY'
)
# Remove URLs that are not secrets (npm registry tarballs, GitHub repositories) before the token check.
strip_allowed() { sed -E 's#(git\+)?(https?|ssh)://(registry\.npmjs\.org|github\.com)[/:][^ "<>?#]*##g'; }
hits=0
n=0
for p in "${patterns[@]}"; do
  n=$((n+1))
  flags="-rEIn"
  case "$p" in "$private") flags="-rEIni" ;; esac   # private names match in any case, like the hook
  if [ "$n" = "$token_index" ]; then
    out="$(grep $flags -e . "$root" 2>/dev/null | strip_allowed | grep -E -e "$p" | sed -E 's/^([^:]+:[0-9]+):.*/\1/' | sed "s#^$root/##")"
  else
    out="$(grep $flags -e "$p" "$root" 2>/dev/null | sed -E 's/^([^:]+:[0-9]+):.*/\1/' | sed "s#^$root/##")"
  fi
  if [ -n "$out" ]; then echo "HIT pattern #$n:"; echo "$out"; hits=$((hits+1)); fi
done
if [ "$hits" -eq 0 ]; then echo "scan: 0 hits"; exit 0; fi
echo "scan: $hits pattern(s) hit"; exit 1
