package gap

import (
	_ "embed"
	"sync"
)

// historyJSON is the committed, pinned result of cmd/gaphistory.
//
//go:embed gap-history.json
var historyJSON []byte

var (
	once     sync.Once
	embedded Result
	embErr   error
)

// Embedded returns the committed result. The Friday warning reads its largest fall from here, never a hardcoded number.
func Embedded() (Result, error) {
	once.Do(func() { embedded, embErr = ParseResult(historyJSON) })
	return embedded, embErr
}
