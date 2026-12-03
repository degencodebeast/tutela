#!/usr/bin/env bash
# Reads anvil output on stdin and writes it to stdout with the fork source removed:
#   1. the exact value of $BASE_RPC_URL, and the same value without its scheme;
#   2. the host of $BASE_RPC_URL with any path, query or port after it;
#   3. every other URL unless its host is 127.0.0.1.
# The value is read from the environment only inside this pipe, to redact it. It is never printed or written.
# Used only by start-fork.sh when FORK_LOG is set, so the fork source never reaches a log file.
exec perl -pe '
  BEGIN {
    $| = 1;
    my $v = $ENV{BASE_RPC_URL} // "";
    (my $bare = $v) =~ s{^[A-Za-z][A-Za-z0-9+.-]*://}{};
    (my $host = $bare) =~ s{^[^@/]*@}{};
    $host =~ s{[/:?#].*$}{};
    @vals = grep { length } ($v, $bare);
    $host_re = length($host) ? qr{\Q$host\E[^\s"\x27,)]*} : undef;
  }
  s{\Q$_\E}{<redacted>}g for @vals;
  s{$host_re}{<redacted>}g if $host_re;
  s{(?:https?|wss?)://(?!127\.0\.0\.1[:/\s"\x27,)]|127\.0\.0\.1$)[^\s"\x27,)]+}{<redacted>}g;
'
