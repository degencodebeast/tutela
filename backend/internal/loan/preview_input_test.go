package loan

import (
	"bytes"
	"math/big"
	"os"
	"testing"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
)

// The guard view asks previewProtect with the guard's committed ABI. The call carries the caller repay amount
// at its largest value, so the guard's own computed repay decides the size (min of the two, no special case).
func TestPreviewProtectInput_packsTheCommittedGuardABI_withTheLargestRepayAmount(t *testing.T) {
	f, err := os.Open("../../../config/abi/TutelaGuard.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	guardABI, err := abi.JSON(f)
	if err != nil {
		t.Fatal(err)
	}
	borrower := common.HexToAddress("0x1234567890abcdef1234567890abcdef12345678")

	input, err := previewProtectInput(guardABI, borrower)
	if err != nil {
		t.Fatalf("pack previewProtect: %v", err)
	}

	selector := crypto.Keccak256([]byte("previewProtect(address,bool,uint256)"))[:4]
	if !bytes.Equal(input[:4], selector) {
		t.Fatalf("selector %x, want %x", input[:4], selector)
	}
	if len(input) != 4+3*32 {
		t.Fatalf("input length %d, want %d", len(input), 4+3*32)
	}
	if got := common.BytesToAddress(input[4 : 4+32]); got != borrower {
		t.Fatalf("borrower %s, want %s", got, borrower)
	}
	if new(big.Int).SetBytes(input[4+32:4+64]).Sign() != 0 {
		t.Fatal("zeroTip must be false")
	}
	largest := new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))
	if got := new(big.Int).SetBytes(input[4+64:]); got.Cmp(largest) != 0 {
		t.Fatalf("maxRepay %s, want 2^256 - 1", got)
	}
}
