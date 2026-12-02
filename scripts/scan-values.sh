#!/usr/bin/env bash
# Scans files for secret-looking VALUES (not names): private key headers, GitHub, OpenAI-style, AWS, Slack and Google
# keys, JWTs, credentials inside URLs and bare 64-hex strings (a private key). Exit 1 on any hit; it prints the file,
# the line number and the kind, never the matched text.
# Usage: scripts/scan-values.sh [file ...]   Default: the Dockerfile, the compose example and the deploy note, if they exist.
set -u
cd "$(dirname "$0")/.."
files=("$@")
if [ ${#files[@]} -eq 0 ]; then
  for f in backend/Dockerfile compose.example.yml docker-compose.example.yml deploy/compose.example.yml docs/deploy-note.md logs/deploy-note.md; do
    [ -f "$f" ] && files+=("$f")
  done
fi

hits=0
check() { # check <kind> <extended regex>
  local kind="$1" re="$2" f out
  for f in "${files[@]}"; do
    [ -f "$f" ] || { echo "scan-values: $f not found" >&2; hits=1; continue; }
    out=$(grep -nE -- "$re" "$f" | cut -d: -f1 | tr '\n' ' ')
    if [ -n "$out" ]; then echo "HIT $kind: $f line(s) $out"; hits=1; fi
  done
}

check "private key header" '-----BEGIN [A-Z0-9 ]*PRIVATE KEY'
check "GitHub token" '(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}'
check "sk- API key" '(^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}'
check "AWS access key id" '(AKIA|ASIA)[0-9A-Z]{16}'
check "Slack token" 'xox[bpas]-[A-Za-z0-9-]{10,}'
check "Google API key" 'AIza[0-9A-Za-z_-]{35}'
check "JWT" 'eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}'
check "credentials in a URL" '[A-Za-z][A-Za-z0-9+.-]*://[^/[:space:]:@]+:[^/[:space:]@]+@'
# 64 hex characters, with or without 0x, that are not an image digest (sha256:<64 hex> is allowed).
for f in "${files[@]}"; do
  [ -f "$f" ] || continue
  out=$(sed -E 's/sha256:[0-9a-fA-F]{64}//g' "$f" | grep -nE '(^|[^0-9a-zA-Z])(0x)?[0-9a-fA-F]{64}($|[^0-9a-zA-Z])' | cut -d: -f1 | tr '\n' ' ')
  if [ -n "$out" ]; then echo "HIT 64-hex string: $f line(s) $out"; hits=1; fi
done

[ "$hits" -eq 0 ] && echo "scan-values: 0 hits"
exit "$hits"
