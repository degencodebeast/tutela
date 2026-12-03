#!/usr/bin/env bash
# Reads anvil output on stdin and writes it to stdout with every URL replaced by <redacted> unless its host is 127.0.0.1.
# Used only by start-fork.sh when FORK_LOG is set, so the fork source never reaches a log file.
exec perl -pe 'BEGIN { $| = 1 } s{(?:https?|wss?)://(?!127\.0\.0\.1[:/\s"\x27,)]|127\.0\.0\.1$)[^\s"\x27,)]+}{<redacted>}g'
