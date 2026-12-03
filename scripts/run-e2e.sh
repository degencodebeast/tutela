#!/usr/bin/env bash
# Runs the page tests (web/, npm run test:e2e) with their output redacted as it is written: the reporter text is the one part of a run
# that can name the fork source in a log, so it goes through scripts/fork-log-filter.sh. Extra arguments go to Playwright.
# Exit code: Playwright's. Callers finish with scripts/capture-finish.sh on every exit path.
set -uo pipefail
cd "$(dirname "$0")/../web" || exit 1
npm run --silent test:e2e -- "$@" 2>&1 | ../scripts/fork-log-filter.sh
exit "${PIPESTATUS[0]}"
