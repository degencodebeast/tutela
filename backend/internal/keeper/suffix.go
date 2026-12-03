package keeper

import (
	"errors"
)

// ercMarker ends every attributed calldata (ERC-8021, 16 bytes).
var ercMarker = []byte{0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21, 0x80, 0x21}

// BuilderCodeSuffix is the ERC-8021 schema 0 suffix: the code in ascii, one byte for its length, one byte for the
// schema id (0), then the marker. The code comes from the shared config, never from a constant here.
func BuilderCodeSuffix(code string) ([]byte, error) {
	if code == "" || len(code) > 255 {
		return nil, errors.New("the Builder Code must be 1 to 255 characters")
	}
	for i := 0; i < len(code); i++ {
		if c := code[i]; c < 0x21 || c > 0x7e || c == ',' {
			return nil, errors.New("the Builder Code must be plain ascii with no comma")
		}
	}
	out := append([]byte(code), byte(len(code)), 0x00)
	return append(out, ercMarker...), nil
}

// WithSuffix returns the call data followed by the suffix.
func WithSuffix(data, suffix []byte) []byte {
	return append(append([]byte{}, data...), suffix...)
}
