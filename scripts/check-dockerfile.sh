#!/usr/bin/env bash
# Checks backend/Dockerfile (or the file named in $1). It needs no network and no Docker.
# Rules: two FROM lines, both from build args that have no default; the digest pattern is enforced in the
# build; the image runs as a non-root USER; no ENV or ARG looks like a secret.
set -u
file="${1:-$(dirname "$0")/../backend/Dockerfile}"
fail=0
bad() { echo "FAIL: $1" >&2; fail=1; }

[ -f "$file" ] || { echo "FAIL: $file not found" >&2; exit 1; }

# Docker reads instructions in any letter case, after any leading spaces or tabs, and joins lines that end in a
# backslash. Check a normalised copy: one logical line each, leading space removed, the first word in capitals.
norm=$(mktemp)
trap 'rm -f "$norm"' EXIT
awk '
  { line = $0; while (line ~ /\\[[:space:]]*$/ && (getline nxt) > 0) { sub(/\\[[:space:]]*$/, " ", line); line = line nxt } }
  { sub(/^[[:space:]]+/, "", line)
    if (match(line, /^[A-Za-z]+/)) line = toupper(substr(line, 1, RLENGTH)) substr(line, RLENGTH + 1)
    print line }' "$file" > "$norm"

from_lines=$(grep -Ec '^FROM[[:space:]]' "$norm")
[ "$from_lines" -eq 2 ] || bad "expected 2 FROM lines, found $from_lines"

# Each FROM image is a build arg, written ${NAME}, with no default.
while IFS= read -r line; do
  img=$(printf '%s' "$line" | awk '{print $2}')
  if ! printf '%s' "$img" | grep -Eq '^\$\{[A-Z_]+\}$'; then bad "FROM does not use a plain build arg: $line"; continue; fi
  name=${img#\$\{}; name=${name%\}}
  grep -Eq "^ARG[[:space:]]+$name[[:space:]]*$" "$norm" || bad "build arg $name has no bare ARG line (a default is not allowed)"
  grep -Eq "^ARG[[:space:]]+$name=" "$norm" && bad "build arg $name has a default"
done < <(grep -E '^FROM[[:space:]]' "$norm")

# The digest pattern is enforced for both args inside the build.
grep -q '@sha256:\[0-9a-f\]{64}' "$file" || bad "no sha256 digest pattern check"
grep -q 'exit 1' "$file" || bad "the digest check does not stop the build"
grep -q 'GO_IMAGE' "$file" && grep -q 'RUNTIME_IMAGE' "$file" || bad "the digest check does not name both args"

# Tiny rules, no attempt to parse every Docker syntax.
# 1. An ARG or ENV instruction (any letter case, any indentation, continued lines included) may not hold KEY, SECRET (also PRIVATE, PASSWD and RPC_URL),
#    TOKEN, PASSWORD or MNEMONIC anywhere in its text, in any letter case. Blank and comment lines inside a continued
#    instruction do not end it. A continuation ends with a backslash or a backtick.
if awk '
  { text = tolower($0); stripped = text; sub(/^[[:space:]]+/, "", stripped) }
  inblock && (stripped == "" || stripped ~ /^#/) { next }
  !inblock && stripped ~ /^(arg|env)([[:space:]]|$)/ { inblock = 1 }
  inblock {
    if (text ~ /(key|secret|token|password|passwd|private|rpc_url|mnemonic)/) found = 1
    if (text !~ /[\\`][[:space:]]*$/) inblock = 0
  }
  END { exit found ? 0 : 1 }' "$file"; then
  bad "an ARG or ENV line holds KEY, SECRET (also PRIVATE, PASSWD and RPC_URL), TOKEN, PASSWORD or MNEMONIC"
fi

# 2. The last stage (the lines after the last FROM, on the normalised copy: continuations joined, any letter case) ends
#    with a USER that is a plain number, or number:number, with no leading zero and not 0. "root", "0", "00", "+0",
#    "0:0" and a ${VARIABLE} are all refused.
user=$(awk '
  /^FROM([[:space:]]|$)/ { user = "" }
  /^USER([[:space:]]|$)/ { split($0, t, /[[:space:]]+/); user = t[2] }
  END { print user }' "$norm")
printf '%s\n' "$user" | grep -Eq '^[1-9][0-9]*(:[1-9][0-9]*)?$' || bad "the final stage has no numeric non-root USER (found '$user')"

# 3. ONBUILD is refused: an ONBUILD instruction can hide an ARG or ENV or a USER from the rules above.
grep -Eq '^ONBUILD([[:space:]]|$)' "$norm" && bad "ONBUILD is not allowed"

# Static build, amd64.
grep -q 'CGO_ENABLED=0' "$file" || bad "no CGO_ENABLED=0"
grep -q -- '-trimpath' "$file" || bad "no -trimpath"
grep -q 'GOARCH=amd64' "$file" || bad "no linux/amd64 target"

[ "$fail" -eq 0 ] && echo "Dockerfile checks pass"
exit "$fail"
