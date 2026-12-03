package keeper

import (
	"bytes"
	"encoding/hex"
	"testing"
)

// Written out by hand from ERC-8021 schema 0: the code in ascii, one length byte, schema id 0, the 16-byte marker.
func TestBuilderCodeSuffix_isCodeLengthSchemaAndMarker(t *testing.T) {
	got, err := BuilderCodeSuffix("bc_tutela_test")
	if err != nil {
		t.Fatal(err)
	}
	const wantHex = "62635f74757465" + "6c615f74657374" + "0e" + "00" + "80218021802180218021802180218021"
	if hex.EncodeToString(got) != wantHex {
		t.Fatalf("suffix %x, want %s", got, wantHex)
	}
}

func TestBuilderCodeSuffix_followsTheCode_notAConstant(t *testing.T) {
	got, err := BuilderCodeSuffix("bc_other")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(got, []byte("bc_other")) || got[8] != 8 {
		t.Fatalf("suffix %x does not follow the code", got)
	}
}

func TestBuilderCodeSuffix_refusesBadCodes(t *testing.T) {
	for _, code := range []string{"", "a,b", "bc_é", "has space"} {
		if _, err := BuilderCodeSuffix(code); err == nil {
			t.Errorf("code %q accepted", code)
		}
	}
}
