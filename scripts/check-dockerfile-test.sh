#!/usr/bin/env bash
# Tests scripts/check-dockerfile.sh: the real Dockerfile passes, and each broken copy fails.
set -u
here=$(cd "$(dirname "$0")" && pwd)
check="$here/check-dockerfile.sh"
real="$here/../backend/Dockerfile"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
status=0

expect() { # expect pass|fail <description> <file>
  "$check" "$3" >/dev/null 2>&1; rc=$?
  if { [ "$1" = pass ] && [ $rc -eq 0 ]; } || { [ "$1" = fail ] && [ $rc -ne 0 ]; }; then echo "ok   $2"; else echo "FAIL $2 (exit $rc)"; status=1; fi
}
mutate() { # mutate <name> <sed expression>
  sed -E "$2" "$real" > "$tmp/$1"; echo "$tmp/$1"
}

expect pass "real Dockerfile" "$real"
expect fail "a default on GO_IMAGE" "$(mutate default 's|^ARG GO_IMAGE$|ARG GO_IMAGE=golang:1.26.2|' )"
expect fail "FROM with a literal tag" "$(mutate tag 's|^FROM \$\{RUNTIME_IMAGE\}|FROM gcr.io/distroless/static-debian12:nonroot|')"
expect fail "no digest pattern" "$(mutate nopattern 's|@sha256:\[0-9a-f\]\{64\}|@sha256:x|')"
expect fail "USER root" "$(mutate root 's|^USER .*|USER root|')"
expect fail "USER missing" "$(mutate nouser '/^USER /d')"
expect fail "a secret-looking ENV" "$(mutate secret 's|^ENV TUTELA_ROOT=/app|ENV TUTELA_SECRET_VALUE=abc|')"
expect fail "a third FROM" "$( { cat "$real"; echo 'FROM ${RUNTIME_IMAGE}'; } > "$tmp/three"; echo "$tmp/three")"
expect fail "no CGO_ENABLED=0" "$(mutate cgo 's|CGO_ENABLED=0 ||')"
expect fail "a secret name second on an ENV line" "$(mutate secret2 's|^ENV TUTELA_ROOT=/app|ENV TUTELA_ROOT=/app TUTELA_SECRET_VALUE=abc|')"
expect fail "a secret name on the old ENV a b form" "$(mutate secret3 's|^ENV TUTELA_ROOT=/app|ENV MY_API_KEY abc|')"
expect fail "a secret name second on an ARG line" "$(mutate secret4 's|^ENV TUTELA_ROOT=/app|ARG GOOD=1 DB_PASSWORD=x|')"
awk '/^ENV TUTELA_ROOT=\/app$/ {print "ENV TUTELA_ROOT=/app \\"; print "    PRIVATE_KEY=abc"; next} {print}' "$real" > "$tmp/cont"
expect fail "a secret name after a line continuation" "$tmp/cont"
# Letter case, leading whitespace and continuations: Docker reads all of them.
expect fail "lowercase env with a secret name" "$(mutate lcenv 's|^ENV TUTELA_ROOT=/app|env TUTELA_SECRET_VALUE=abc|')"
expect fail "lowercase arg with a secret name" "$(mutate lcarg 's|^ENV TUTELA_ROOT=/app|arg DB_PASSWORD|')"
expect fail "indented ENV with a secret name" "$(mutate indent 's|^ENV TUTELA_ROOT=/app|    ENV TUTELA_SECRET_VALUE=abc|')"
expect fail "tab-indented ENV with a secret name" "$(mutate tabenv $'s|^ENV TUTELA_ROOT=/app|\tENV AUTH_TOKEN=abc|')"
expect fail "mixed-case Env with a secret name second" "$(mutate mixed 's|^ENV TUTELA_ROOT=/app|Env TUTELA_ROOT=/app MY_API_KEY=abc|')"
expect fail "lowercase user root at the end" "$( { cat "$real"; echo 'user root'; } > "$tmp/lcuser"; echo "$tmp/lcuser")"
expect fail "indented USER 0 at the end" "$( { cat "$real"; printf '  USER 0\n'; } > "$tmp/iduser"; echo "$tmp/iduser")"
expect fail "lowercase third from" "$( { cat "$real"; echo 'from ${RUNTIME_IMAGE}'; } > "$tmp/lcfrom"; echo "$tmp/lcfrom")"
expect fail "indented third FROM" "$( { cat "$real"; echo '  FROM ${RUNTIME_IMAGE}'; } > "$tmp/idfrom"; echo "$tmp/idfrom")"
expect fail "lowercase from with a literal tag" "$(mutate lcfromtag 's|^FROM \$\{RUNTIME_IMAGE\}|from gcr.io/distroless/static-debian12:nonroot|')"
expect fail "lowercase arg with a default" "$(mutate lcdefault 's|^ARG GO_IMAGE$|arg GO_IMAGE=golang:1.26.2|')"
awk '/^ENV TUTELA_ROOT=\/app$/ {print "env TUTELA_ROOT=/app \\"; print "    A=1 \\"; print "    some_token=abc"; next} {print}' "$real" > "$tmp/cont2"
expect fail "lowercase env, secret name on the third continued line" "$tmp/cont2"
expect fail "ENV a b form, lowercase, secret name" "$(mutate lcold 's|^ENV TUTELA_ROOT=/app|env GITHUB_TOKEN abc|')"
expect pass "TUTELA_ROOT and TUTELA_CONFIG are not secrets" "$real"
# Every saved bad copy must fail (gate evidence from earlier rounds).
for f in "$here"/fixtures/dockerfile-bad/*; do expect fail "saved bad copy $(basename "$f")" "$f"; done

# The keeper image: the same rules, one process (no HEALTHCHECK, no EXPOSE, the keeper as the only entry point), and a restart policy of unless-stopped.
keeper="$here/../backend/Dockerfile.keeper"
expect pass "keeper Dockerfile" "$keeper"
for bad in HEALTHCHECK EXPOSE; do
  if grep -Eq "^$bad" "$keeper"; then echo "FAIL keeper Dockerfile has $bad"; status=1; else echo "ok   keeper Dockerfile has no $bad"; fi
done
if grep -q '^ENTRYPOINT \["/app/keeper"\]$' "$keeper"; then echo "ok   keeper entry point is the keeper alone"; else echo "FAIL keeper entry point"; status=1; fi
if grep -q 'restart: unless-stopped' "$here/../backend/keeper.compose.yml"; then echo "ok   keeper restarts unless stopped"; else echo "FAIL keeper restart policy"; status=1; fi
if grep -Eiq '(key|secret|token)[a-z_]*:[[:space:]]*[0-9a-fA-F]{32,}' "$here/../backend/keeper.compose.yml"; then echo "FAIL keeper compose holds a secret value"; status=1; fi
# The keeper compose file: an exact image tag the operator sets (no :latest, no bare name), no pull, and fixed limits.
compose="$here/../backend/keeper.compose.yml"
if grep -Eq '^[[:space:]]+image: tutela-keeper:\$\{KEEPER_TAG:\?[^}]+\}[[:space:]]*$' "$compose"; then echo "ok   keeper image is an exact tag the operator sets"; else echo "FAIL keeper image tag"; status=1; fi
if grep -Eq 'image:.*(:latest|tutela-keeper[[:space:]]*$)' "$compose"; then echo "FAIL keeper image is latest or a bare name"; status=1; fi
if grep -Eq '^[[:space:]]+pull_policy: never[[:space:]]*$' "$compose"; then echo "ok   keeper never pulls"; else echo "FAIL keeper pull policy"; status=1; fi
if grep -Eq '^[[:space:]]+mem_limit: 256m[[:space:]]*$' "$compose"; then echo "ok   keeper memory limit 256m"; else echo "FAIL keeper memory limit"; status=1; fi
if grep -Eq '^[[:space:]]+cpus: 0\.5[[:space:]]*$' "$compose"; then echo "ok   keeper cpu limit 0.5"; else echo "FAIL keeper cpu limit"; status=1; fi
exit $status
