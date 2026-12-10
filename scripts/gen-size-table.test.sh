#!/usr/bin/env bash
# The committed size table must equal what scripts/gen-size-table.py makes from the fixed rows. No chain, no network.
# The table's expected sizes come from the generator's own model, so a hand edit of the table fails here.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
table="$repo/backend/internal/keeper/testdata/size-table.json"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
python3 -I "$here/gen-size-table.py" > "$tmp" || { echo "FAIL: the generator failed"; exit 1; }
if cmp -s "$tmp" "$table"; then
  echo "ok: the committed size table equals the generator's output ($(jq '.rows | length' "$table") rows)"
else
  echo "FAIL: the committed size table differs from the generator's output (run: python3 -I scripts/gen-size-table.py > $table)"
  exit 1
fi
