#!/usr/bin/env bash
# Reads anvil output on stdin and writes it to stdout with the fork source removed:
#   1. the exact value of $BASE_RPC_URL, and the same value without its scheme;
#   2. every 8-character-or-longer piece of the value after its host (a key on its own), and the host of $BASE_RPC_URL with any path, query or port after it;
#   3. every other URL unless its host is 127.0.0.1.
# FORK_LOG_TS=1 puts the local time (to the microsecond) in front of each line, to line the log up with the server log.
# The value is read from the environment only inside this pipe, to redact it. It is never printed or written.
# Used only by start-fork.sh when FORK_LOG is set, so the fork source never reaches a log file.
exec perl -pe '
  BEGIN {
    $| = 1;
    $stamp = $ENV{FORK_LOG_TS} ? 1 : 0;
    if ($stamp) { require Time::HiRes; require POSIX; }
    my $v = $ENV{BASE_RPC_URL} // "";
    (my $bare = $v) =~ s{^[A-Za-z][A-Za-z0-9+.-]*://}{};
    (my $host = $bare) =~ s{^[^@/]*@}{};
    $host =~ s{[/:?#].*$}{};
    my @pieces = grep { length($_) >= 8 && lc($_) ne lc($host) } split m{[/@:?#=&]}, $bare;
    @vals = grep { length } ($v, $bare, @pieces);
    $host_re = length($host) ? qr{\Q$host\E[^\s"\x27,)]*}i : undef;
  }
  for my $x (@vals) { s{\Q$x\E}{<redacted>}gi }
  s{$host_re}{<redacted>}gi if $host_re;
  s{(?:https?|wss?)://(?!127\.0\.0\.1[:/\s"\x27,)]|127\.0\.0\.1$)[^\s"\x27,)]+}{<redacted>}g;
  if ($stamp) { my ($s, $f) = Time::HiRes::gettimeofday(); $_ = POSIX::strftime("%H:%M:%S", localtime($s)) . sprintf(".%06d ", $f) . $_; }
'
