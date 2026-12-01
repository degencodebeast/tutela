// Package redact is the last layer before a log line or printed error leaves the process: it removes the
// RPC address that the process reads from TUTELA_RPC_URL. The first layer is rpcerr.Safe.
package redact

import (
	"io"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

// Writer returns a writer that replaces, case-insensitively, the RPC address, its host, and its path and
// query (when they are more than "/") with "[rpc]" in each write, then passes the write on to w.
func Writer(w io.Writer, rpcURL string) io.Writer {
	parts := []string{rpcURL}
	if u, err := url.Parse(rpcURL); err == nil {
		parts = append(parts, u.Host, u.Hostname())
		if u.Path != "" && u.Path != "/" {
			parts = append(parts, u.Path)
		}
		if u.RawQuery != "" {
			parts = append(parts, u.RawQuery)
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
