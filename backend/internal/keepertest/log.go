package keepertest

import (
	"fmt"
	"strings"
	"sync"
)

// Log captures the keeper's log lines, so a test can search them.
type Log struct {
	mu    sync.Mutex
	lines []string
}

func (l *Log) Printf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

// Text is every captured line.
func (l *Log) Text() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(l.lines, "\n")
}
