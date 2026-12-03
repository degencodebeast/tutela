#!/usr/bin/env bash
# Adds the question-id scan (scripts/qid-scan.sh) to this repository's pre-commit and commit-msg hooks, in the
# repository's own hooks folder. Run it once in each fresh clone. A second run changes nothing: a hook that already
# calls qid-scan.sh is left alone. It never touches a global hooks folder (for example ~/.config/git/hooks).
set -euo pipefail
hooks="$(git rev-parse --git-common-dir)/hooks"
mkdir -p "$hooks"

pre_block='qs="$(git rev-parse --show-toplevel)/scripts/qid-scan.sh"
if [ -x "$qs" ]; then git diff --cached -U0 | grep '"'"'^+'"'"' | "$qs" || exit 1; fi'
msg_block='qs="$(git rev-parse --show-toplevel)/scripts/qid-scan.sh"
if [ -x "$qs" ]; then "$qs" < "$1" || exit 1; fi'

add_block() { # <hook file> <block>
  local file="$1" block="$2" body
  if [ -f "$file" ] && grep -q 'qid-scan.sh' "$file"; then return 0; fi
  if [ -f "$file" ]; then
    body="$(cat "$file")"
    # The block goes before a closing "exit 0", so it runs.
    if [ "$(printf '%s\n' "$body" | sed '/^[[:space:]]*$/d' | tail -n 1)" = "exit 0" ]; then
      body="$(printf '%s\n' "$body" | sed '$d')"
      while [ -n "$body" ] && [ -z "$(printf '%s\n' "$body" | tail -n 1)" ]; do body="$(printf '%s\n' "$body" | sed '$d')"; done
    fi
    printf '%s\n%s\nexit 0\n' "$body" "$block" > "$file"
  else
    printf '#!/bin/sh\n%s\nexit 0\n' "$block" > "$file"
  fi
  chmod +x "$file"
  echo "install-hooks: added the question-id scan to $(basename "$file")"
}

add_block "$hooks/pre-commit" "$pre_block"
add_block "$hooks/commit-msg" "$msg_block"
