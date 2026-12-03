#!/usr/bin/env bash
# Test: install-hooks.sh adds the scan to both hooks of a scratch repository, a second run changes nothing, an
# existing hook keeps its own lines, and the scan then refuses an id in a commit message and in a staged line.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
q() { printf 'Q%s' "$1"; }   # the ids are built at run time so this file passes the scan
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
git -C "$t" init -q; git -C "$t" config user.email t@example.invalid; git -C "$t" config user.name t
mkdir -p "$t/scripts"; cp "$here/qid-scan.sh" "$t/scripts/"; cp "$here/install-hooks.sh" "$t/scripts/"
printf '#!/bin/sh\necho existing-line\nexit 0\n' > "$t/.git/hooks/pre-commit"; chmod +x "$t/.git/hooks/pre-commit"
run() { (cd "$t" && HOME="$t/home" ./scripts/install-hooks.sh); }
run > "$t/out1" 2>&1 || bad "first run failed: $(cat "$t/out1")"
grep -q 'qid-scan.sh' "$t/.git/hooks/pre-commit" && grep -q 'qid-scan.sh' "$t/.git/hooks/commit-msg" && ok "both hooks call the scan" || bad "a hook lacks the scan"
grep -q 'existing-line' "$t/.git/hooks/pre-commit" && ok "the existing hook line is kept" || bad "existing line lost"
before="$(cat "$t/.git/hooks/pre-commit" "$t/.git/hooks/commit-msg" | cksum)"
run > "$t/out2" 2>&1
after="$(cat "$t/.git/hooks/pre-commit" "$t/.git/hooks/commit-msg" | cksum)"
[ "$before" = "$after" ] && ok "a second run changes nothing" || bad "a second run changed a hook"
[ -z "$(cat "$t/out2")" ] && ok "a second run prints nothing" || bad "second run printed: $(cat "$t/out2")"
[ "$(tail -n 1 "$t/.git/hooks/pre-commit")" = "exit 0" ] && ok "the block runs before the closing exit" || bad "block after exit"
[ ! -e "$t/home" ] && ok "no file under HOME was touched" || bad "something was written under HOME"
printf 'a\n' > "$t/a.txt"; git -C "$t" add a.txt
git -C "$t" commit -q -m "plain message" >/dev/null 2>&1 && ok "a clean commit passes" || bad "a clean commit was refused"
printf '// %s\n' "$(q 67c)" > "$t/b.txt"; git -C "$t" add b.txt
git -C "$t" commit -q -m "plain message" >/dev/null 2>&1 && bad "a staged id was allowed" || ok "a staged id is refused"
git -C "$t" reset -q b.txt
git -C "$t" commit -q --allow-empty -m "fix $(q 43)" >/dev/null 2>&1 && bad "an id in a message was allowed" || ok "an id in a message is refused"
exit $fail
