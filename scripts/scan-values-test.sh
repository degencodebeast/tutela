#!/usr/bin/env bash
# Tests scripts/scan-values.sh with one fixture per pattern and a clean file. The fake values are built from parts here.
set -u
here=$(cd "$(dirname "$0")" && pwd)
scan="$here/scan-values.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
status=0
a20=$(printf 'a%.0s' $(seq 20)); a36=$(printf 'b%.0s' $(seq 36)); h64=$(printf 'c1%.0s' $(seq 32))

case_() { # case_ <name> <expect hit|clean> <content>
  printf '%s\n' "$3" > "$tmp/$1"
  "$scan" "$tmp/$1" >/dev/null 2>&1; rc=$?
  if { [ "$2" = hit ] && [ $rc -ne 0 ]; } || { [ "$2" = clean ] && [ $rc -eq 0 ]; }; then echo "ok   $1"; else echo "FAIL $1 (exit $rc)"; status=1; fi
}
case_ clean clean $'FROM ${GO_IMAGE}\nENV TUTELA_ROOT=/app\n# digest golang:1.26.2@sha256:'"$h64"$'\nRUN echo hello'
case_ private-key hit "-----BEGIN ""RSA PRIVATE KEY-----"
case_ private-key-plain hit "-----BEGIN ""PRIVATE KEY-----"
case_ github-ghp hit "token=ghp_$a36"
case_ github-pat hit "x github_pat_${a36}_zz"
case_ sk hit "OPENAI=sk-$a36"
case_ aws hit "id AKIA$(printf 'A%.0s' $(seq 16))"
case_ slack-bot hit "xoxb-1234567890-abcdefghij"
case_ slack-user hit "xoxp-1234567890-abcdefghij"
case_ google hit "AIza$a36"
case_ jwt hit "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl"
case_ url-credentials hit "https://user:pa55word@host.example/path"
case_ hex64 hit "key $h64"
case_ hex64-0x hit "0x$h64"
case_ hex64-digest-allowed clean "image@sha256:$h64"
case_ short-hex clean "abc 0123456789abcdef"
case_ url-no-credentials clean "https://host.example/path"
"$scan" "$tmp/does-not-exist" >/dev/null 2>&1 && { echo "FAIL missing file"; status=1; } || echo "ok   missing file fails"
exit $status
