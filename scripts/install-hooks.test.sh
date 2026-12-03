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
[ "$(sed -n 2p "$t/.git/hooks/pre-commit")" = "qs=\"\$(git rev-parse --show-toplevel)/scripts/qid-scan.sh\"" ] && ok "the block sits right after the first line" || bad "block is not right after the first line"
[ ! -e "$t/home" ] && ok "no file under HOME was touched" || bad "something was written under HOME"
printf 'a\n' > "$t/a.txt"; git -C "$t" add a.txt
git -C "$t" commit -q -m "plain message" >/dev/null 2>&1 && ok "a clean commit passes" || bad "a clean commit was refused"
printf '// %s\n' "$(q 67c)" > "$t/b.txt"; git -C "$t" add b.txt
git -C "$t" commit -q -m "plain message" >/dev/null 2>&1 && bad "a staged id was allowed" || ok "a staged id is refused"
git -C "$t" reset -q b.txt
git -C "$t" commit -q --allow-empty -m "fix $(q 43)" >/dev/null 2>&1 && bad "an id in a message was allowed" || ok "an id in a message is refused"
# An existing hook that ends in "false" refuses before the install and still refuses after it (no exit 0 is appended).
t2="$(mktemp -d)"; trap 'rm -rf "$t" "$t2"' EXIT
git -C "$t2" init -q; git -C "$t2" config user.email t@example.invalid; git -C "$t2" config user.name t
mkdir -p "$t2/scripts"; cp "$here/qid-scan.sh" "$here/install-hooks.sh" "$t2/scripts/"
printf '#!/bin/sh\nfalse\n' > "$t2/.git/hooks/pre-commit"; chmod +x "$t2/.git/hooks/pre-commit"
printf 'a\n' > "$t2/a.txt"; git -C "$t2" add a.txt
git -C "$t2" commit -q -m m >/dev/null 2>&1 && bad "a hook ending in false allowed before the install" || ok "a hook ending in false refuses before the install"
(cd "$t2" && ./scripts/install-hooks.sh >/dev/null 2>&1)
git -C "$t2" commit -q -m m >/dev/null 2>&1 && bad "a hook ending in false allows after the install" || ok "a hook ending in false still refuses after the install"
# An existing hook that ends in exec still runs the scan: a staged id is refused.
t3="$(mktemp -d)"; trap 'rm -rf "$t" "$t2" "$t3"' EXIT
git -C "$t3" init -q; git -C "$t3" config user.email t@example.invalid; git -C "$t3" config user.name t
mkdir -p "$t3/scripts"; cp "$here/qid-scan.sh" "$here/install-hooks.sh" "$t3/scripts/"
printf '#!/bin/sh\nexec true\n' > "$t3/.git/hooks/pre-commit"; chmod +x "$t3/.git/hooks/pre-commit"
(cd "$t3" && ./scripts/install-hooks.sh >/dev/null 2>&1)
printf '// %s\n' "$(q 67c)" > "$t3/b.txt"; git -C "$t3" add b.txt
git -C "$t3" commit -q -m m >/dev/null 2>&1 && bad "an exec hook skipped the scan" || ok "a hook ending in exec still runs the scan"
# A hook whose first line has no trailing newline: the block must not join the #! line, so git can still run the hook.
t4="$(mktemp -d)"; trap 'rm -rf "$t" "$t2" "$t3" "$t4" "$t5"' EXIT
git -C "$t4" init -q; git -C "$t4" config user.email t@example.invalid; git -C "$t4" config user.name t
mkdir -p "$t4/scripts"; cp "$here/qid-scan.sh" "$here/install-hooks.sh" "$t4/scripts/"
printf '#!/bin/sh' > "$t4/.git/hooks/pre-commit"; chmod +x "$t4/.git/hooks/pre-commit"
(cd "$t4" && ./scripts/install-hooks.sh >/dev/null 2>&1)
[ "$(sed -n 1p "$t4/.git/hooks/pre-commit")" = "#!/bin/sh" ] && ok "a first line without a newline stays on its own line" || bad "the block joined the first line: $(sed -n 1p "$t4/.git/hooks/pre-commit")"
printf 'a\n' > "$t4/a.txt"; git -C "$t4" add a.txt
git -C "$t4" commit -q -m m >/dev/null 2>&1 && ok "git runs a hook that had no trailing newline" || bad "git could not run the hook"
# A symlinked hook stays a symlink: the install refuses, says why, and changes neither the link nor its target.
t5="$(mktemp -d)"
git -C "$t5" init -q
mkdir -p "$t5/scripts"; cp "$here/qid-scan.sh" "$here/install-hooks.sh" "$t5/scripts/"
printf '#!/bin/sh\nexit 0\n' > "$t5/shared-hook"; chmod +x "$t5/shared-hook"; ln -s "$t5/shared-hook" "$t5/.git/hooks/pre-commit"
shared_before="$(cksum < "$t5/shared-hook")"
(cd "$t5" && ./scripts/install-hooks.sh > "$t5/out" 2>&1); rc=$?
[ -L "$t5/.git/hooks/pre-commit" ] && ok "a symlinked hook is still a symlink" || bad "the symlink became a plain file"
[ "$(cksum < "$t5/shared-hook")" = "$shared_before" ] && ok "the symlink's target is unchanged" || bad "the symlink's target was changed"
[ "$rc" != 0 ] && grep -qi "symlink" "$t5/out" && ok "the refusal says it is a symlink" || bad "no refusal (rc $rc): $(cat "$t5/out")"
exit $fail
