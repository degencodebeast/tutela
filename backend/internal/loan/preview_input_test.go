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

// The guard's answer to previewProtect is the plan; the page needs what protect would sell and repay, and whether the
// unsold rest goes to the borrower's wallet (a frozen guarded stock).
func TestDecodeProtectPreview_readsTheRepayAndTheSliceOfThePlan(t *testing.T) {
	f, err := os.Open("../../../config/abi/TutelaGuard.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	guardABI, err := abi.JSON(f)
	if err != nil {
		t.Fatal(err)
	}
	// Distinct values in every field, so a swap between any two fails.
	plan := struct {
		Borrower           common.Address
		Stock              *big.Int
		Repay              *big.Int
		Need               *big.Int
		Slice              *big.Int
		HealthFactorBefore *big.Int
		HealthFactorAfter  *big.Int
		Fee                *big.Int
		Tip                *big.Int
		OraclePrice        *big.Int
		TwapPrice          *big.Int
		FloorPrice         *big.Int
		RestToWallet       bool
	}{common.HexToAddress("0x01"), big.NewInt(5), big.NewInt(111_000_000), big.NewInt(112_000_000), big.NewInt(70_000_000),
		big.NewInt(1_100), big.NewInt(1_250), big.NewInt(113), big.NewInt(114), big.NewInt(115), big.NewInt(116), big.NewInt(117), true}
	out, err := guardABI.Methods["previewProtect"].Outputs.Pack(plan)
	if err != nil {
		t.Fatal(err)
	}
	got, err := decodeProtectPreview(guardABI, out)
	if err != nil {
		t.Fatal(err)
	}
	if got.Repay.Cmp(big.NewInt(111_000_000)) != 0 || got.Slice.Cmp(big.NewInt(70_000_000)) != 0 || !got.RestToWallet {
		t.Errorf("repay %v, slice %v, rest to wallet %v", got.Repay, got.Slice, got.RestToWallet)
	}
	plan.RestToWallet = false
	if out, err = guardABI.Methods["previewProtect"].Outputs.Pack(plan); err != nil {
		t.Fatal(err)
	}
	if got, err = decodeProtectPreview(guardABI, out); err != nil || got.RestToWallet {
		t.Errorf("unfrozen plan: rest to wallet %v, err %v", got, err)
	}
	if _, err := decodeProtectPreview(guardABI, []byte{1, 2, 3}); err == nil {
		t.Error("a short answer must fail")
	}
}
