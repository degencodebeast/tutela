// Package redact is the last layer before a log line or printed error leaves the process: it removes the
// RPC address that the process reads (TUTELA_SERVER_RPC_URL, TUTELA_KEEPER_RPC_URL, TUTELA_LOG_RPC_URL or TUTELA_RPC_URL). The first layer is rpcerr.Safe.
package redact

import (
	"io"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
)

// EnvWriter is Writer for every RPC address in this process's environment, so each binary hides the
// variable it reads without naming it.
func EnvWriter(w io.Writer) io.Writer {
	var urls []string
	for _, name := range []string{"TUTELA_SERVER_RPC_URL", "TUTELA_KEEPER_RPC_URL", "TUTELA_RPC_URL", "TUTELA_KEEPER_BACKUP_RPC_URL", "TUTELA_KEEPER_HEARTBEAT_URL", "TUTELA_KEEPER_ALERT_URL", "TUTELA_LOG_RPC_URL"} {
		if v := os.Getenv(name); v != "" {
			urls = append(urls, v)
			if name == "TUTELA_LOG_RPC_URL" || name == "TUTELA_SERVER_RPC_URL" {
				// A list: each item alone must be hidden, since a log line holds one address.
				for _, item := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == ' ' || r == '\n' || r == '\t' || r == '\r' }) {
					urls = append(urls, item)
				}
			}
		}
	}
	return Writer(w, urls...)
}

// Writer returns a writer that replaces, case-insensitively, the RPC address, its host, and its path and
// query (when they are more than "/") with "[rpc]" in each write, then passes the write on to w.
func Writer(w io.Writer, rpcURLs ...string) io.Writer {
	var parts []string
	for _, rpcURL := range rpcURLs {
		parts = append(parts, rpcURL)
		if u, err := url.Parse(rpcURL); err == nil {
			parts = append(parts, u.Host, u.Hostname())
			if u.Path != "" && u.Path != "/" {
				parts = append(parts, u.Path)
			}
			if u.RawQuery != "" {
				parts = append(parts, u.RawQuery)
			}
		}
	}
	// Longest first, so the full address is replaced before its pieces.
	sort.Slice(parts, func(i, j int) bool { return len(parts[i]) > len(parts[j]) })
	var quoted []string
	for _, p := range parts {
		if p != "" {
			quoted = append(quoted, regexp.QuoteMeta(p))
		}
	}
	if len(quoted) == 0 {
		return w
	}
	return &writer{w: w, re: regexp.MustCompile("(?i)" + strings.Join(quoted, "|"))}
}

type writer struct {
	w  io.Writer
	re *regexp.Regexp
}

func (r *writer) Write(p []byte) (int, error) {
	if _, err := r.w.Write(r.re.ReplaceAll(p, []byte("[rpc]"))); err != nil {
		return 0, err
	}
	return len(p), nil
}
