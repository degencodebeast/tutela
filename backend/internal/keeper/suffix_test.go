package keeper

import (
	"bytes"
	"encoding/hex"
	"path/filepath"
	"testing"

	"tutela/backend/internal/config"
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

// The keeper's suffix comes from the loaded config: with the mainnet config it carries the registered code
// (ascii, length 11, schema 0, then the marker), as NewChain builds it.
func TestBuilderCodeSuffix_ofTheLoadedMainnetConfig_carriesTheRegisteredCode(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	cfg, err := config.Load(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	got, err := BuilderCodeSuffix(cfg.BuilderCode.Value)
	if err != nil {
		t.Fatal(err)
	}
	const wantHex = "62635f6b6c79306538747" + "3" + "0b" + "00" + "80218021802180218021802180218021"
	if hex.EncodeToString(got) != wantHex || !bytes.Contains(got, []byte("bc_kly0e8ts")) {
		t.Fatalf("suffix %x, want %s", got, wantHex)
	}
}
