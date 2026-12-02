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

# Non-root runtime user.
user=$(grep -E '^USER[[:space:]]' "$norm" | tail -1 | awk '{print $2}')
case "$user" in
  ""|root|0|0:*|root:*) bad "USER is missing or root ($user)" ;;
esac

# No secret-looking ENV or ARG names. Every name on each line counts: "ENV a=b c=d", "ENV a b", "ARG a b" and
# lines joined with a trailing backslash.
names=$(awk '
  /^(ENV|ARG)[[:space:]]/ {
    n = split($0, t, /[[:space:]]+/)
    for (i = 2; i <= n; i++) {
      if (t[i] == "") continue
      if (i == 2 || t[i] ~ /=/) { name = t[i]; sub(/=.*/, "", name); print name }
    }
  }' "$norm")
if printf '%s\n' "$names" | grep -Eiq '(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|API_?KEY|RPC_URL|MNEMONIC|KEYSTORE)'; then
  bad "an ENV or ARG name looks like a secret"
fi

# Static build, amd64.
grep -q 'CGO_ENABLED=0' "$file" || bad "no CGO_ENABLED=0"
grep -q -- '-trimpath' "$file" || bad "no -trimpath"
grep -q 'GOARCH=amd64' "$file" || bad "no linux/amd64 target"

[ "$fail" -eq 0 ] && echo "Dockerfile checks pass"
exit "$fail"
