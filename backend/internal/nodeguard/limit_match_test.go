package nodeguard

import "testing"

func TestIsLimitError_429OnlyAsAWord_neverInsideAHexNumber(t *testing.T) {
	for msg, want := range map[string]bool{
		"429 Too Many Requests": true,
		"status 429":            true,
		"error 429: slow down":  true,
		"this block range should work: [0x24290a0, 0x24290aa]": false,
		"missing trie node 3f9a4290c1 (path )":                 false,
		"header for block 14290 not found":                     false,
		"execution reverted: over limit":                       false,
		"intrinsic gas too low: gas limit reached":             false,
	} {
		code := -32000
		if got := isLimitError(code, msg); got != want {
			t.Errorf("isLimitError(%d, %q) = %v, want %v", code, msg, got, want)
		}
	}
}
