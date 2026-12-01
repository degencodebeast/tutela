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

patterns=(
  '0x[0-9a-fA-F]{64}'                                              # key or hash with prefix
  "$private"                                                       # private names, from the pattern file
  'https?://[^ "<>]*(quiknode|alchemy|infura|ankr|drpc|blastapi)'  # provider RPC URL
  'https?://(([a-z0-9-]+\.)+[a-z]{2,})/[^ ]*[0-9a-f]{20,}'         # URL with a long token
  '/[U]sers/|/[h]ome/[a-z]'                                        # workspace paths
  'BASE_RPC_UR[L]=["'"'"']?(https?|wss?)'                          # a set RPC value
  '[m]nemonic|[k]eystore|BEGIN [A-Z ]*PRIVATE KEY'
)
hits=0
for p in "${patterns[@]}"; do
  out="$(grep -rEIn -e "$p" "$root" 2>/dev/null | sed -E 's/^([^:]+:[0-9]+):.*/\1/' | sed "s#^$root/##")"
  if [ -n "$out" ]; then echo "HIT:"; echo "$out"; hits=$((hits+1)); fi
done
if [ "$hits" -eq 0 ]; then echo "scan: 0 hits"; exit 0; fi
echo "scan: $hits pattern(s) hit"; exit 1
