#!/usr/bin/env bash
# Adds the question-id scan (scripts/qid-scan.sh) to this repository's pre-commit and commit-msg hooks, in the
# repository's own hooks folder. Run it once in each fresh clone. A second run changes nothing: a hook that already
# calls qid-scan.sh is left alone. A hook that is a symlink is refused (exit 1, with the reason) and left as it is. It never touches a global hooks folder (for example ~/.config/git/hooks).
set -euo pipefail
hooks="$(git rev-parse --git-common-dir)/hooks"
mkdir -p "$hooks"

pre_block='qs="$(git rev-parse --show-toplevel)/scripts/qid-scan.sh"
if [ -x "$qs" ]; then git diff --cached -U0 | grep '"'"'^+'"'"' | "$qs" || exit 1; fi'
msg_block='qs="$(git rev-parse --show-toplevel)/scripts/qid-scan.sh"
if [ -x "$qs" ]; then "$qs" < "$1" || exit 1; fi'

add_block() { # <hook file> <block>
  local file="$1" block="$2"
  if [ -f "$file" ] && grep -q 'qid-scan.sh' "$file"; then return 0; fi
  if [ -L "$file" ]; then
    # Replacing the file would turn the link into a plain copy, and editing the target would change every hook that shares it.
    echo "install-hooks: $(basename "$file") is a symlink; not changed. Add the scan to its target by hand, or replace the link with a file." >&2
    return 1
  fi
  if [ -f "$file" ]; then
    # The block goes right after the first line, so it runs before anything the hook does, including an exec or a
    # failing command. Nothing is appended, so the hook's own exit status is unchanged.
    { printf '%s\n' "$(sed -n '1p' "$file")"; printf '%s\n' "$block"; sed -n '2,$p' "$file"; } > "$file.new" && mv "$file.new" "$file"
  else
    printf '#!/bin/sh\n%s\nexit 0\n' "$block" > "$file"
  fi
  chmod +x "$file"
  echo "install-hooks: added the question-id scan to $(basename "$file")"
}

status=0
add_block "$hooks/pre-commit" "$pre_block" || status=1
add_block "$hooks/commit-msg" "$msg_block" || status=1
exit "$status"
