package loan

import (
	"math/big"
	"os"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
)

// After any protect, the guard refuses the next one for the rest of the short window (the volume budget), and
// for 15 minutes after a protect that reached the target. Both are waits, not a stuck protect.
func TestStuckReason_windowBudgetUsed_isNotStuck(t *testing.T) {
	if got := stuckReason("WindowBudgetUsed(5000000, 217916000000, 217916000000)"); got != "" {
		t.Errorf("stuckReason = %q, want \"\" (a wait for the next window)", got)
	}
}

func TestStuckReason_inCooldown_isNotStuck(t *testing.T) {
	if got := stuckReason("InCooldown(1795651425)"); got != "" {
		t.Errorf("stuckReason = %q, want \"\" (a wait for the cooldown to end)", got)
	}
}

func TestStuckReason_marketCause_isKept(t *testing.T) {
	const reason = "FeeAtCeiling(5, 25000)"
	if got := stuckReason(reason); got != reason {
		t.Errorf("stuckReason = %q, want %q", got, reason)
	}
}

// A loan under 1 whose repay is set too small to bring it back: the stuck text names the limit, so the borrower
// knows what to raise. The codes are the guard's RepayLimit order.
func TestStuckReason_healthStaysUnderOne_namesTheLimit(t *testing.T) {
	cases := map[string]string{
		"0": "caller's amount",
		"1": "volume budget",
		"2": "slice cap",
		"3": "allowance",
		"4": "guarded stock supplied",
	}
	for code, limit := range cases {
		reason := "HealthStaysUnderOne(limit=" + code + ", healthFactor=0.97)"
		want := "Loan is below 1. The " + limit + " limits this protect, so it cannot bring the loan back."
		if got := stuckReason(reason); got != want {
			t.Errorf("stuckReason(%q) = %q, want %q", reason, got, want)
		}
	}
}

// A code the server does not know keeps the decoded refusal, so nothing is hidden.
func TestStuckReason_healthStaysUnderOne_unknownCode_keepsTheRefusal(t *testing.T) {
	const reason = "HealthStaysUnderOne(limit=9, healthFactor=0.97)"
	if got := stuckReason(reason); got != reason {
		t.Errorf("stuckReason = %q, want %q", got, reason)
	}
}

// The guard's revert data, decoded with the committed ABI, gives the stuck text for the slice cap.
func TestStuckReason_healthStaysUnderOne_fromTheCommittedABI(t *testing.T) {
	f, err := os.Open("../../../config/abi/TutelaGuard.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	guardABI, err := abi.JSON(f)
	if err != nil {
		t.Fatal(err)
	}
	data := crypto.Keccak256([]byte("HealthStaysUnderOne(uint8,uint256)"))[:4]
	data = append(data, common.LeftPadBytes(big.NewInt(2).Bytes(), 32)...)
	data = append(data, common.LeftPadBytes(new(big.Int).Mul(big.NewInt(97), big.NewInt(1e16)).Bytes(), 32)...)
	want := "Loan is below 1. The slice cap limits this protect, so it cannot bring the loan back."
	if got := stuckReason(DecodeRevert(guardABI, data)); got != want {
		t.Errorf("stuck text = %q, want %q", got, want)
	}
}

// Every loan-under-1 limit has a cause: allowance and stock (the borrower lifts them), cap (the borrower repays), and waits (the caller's amount and the volume budget clear without the borrower).
func TestCannotActCause_namesTheLimitTheBorrowerCanLift(t *testing.T) {
	cases := map[string]string{
		"HealthStaysUnderOne(limit=0, healthFactor=0.97)": "waits",
		"HealthStaysUnderOne(limit=1, healthFactor=0.97)": "waits",
		"HealthStaysUnderOne(limit=2, healthFactor=0.97)": "cap",
		"HealthStaysUnderOne(limit=3, healthFactor=0.97)": "allowance",
		"HealthStaysUnderOne(limit=4, healthFactor=0.97)": "stock",
		"HealthStaysUnderOne(limit=9, healthFactor=0.97)": "",
		"PriceBelowFloor()":     "",
		"StockOff(reserveId=5)": "stockOff",
		"":                      "",
	}
	for refusal, want := range cases {
		if got := cannotActCause(refusal); got != want {
			t.Errorf("cannotActCause(%q) = %q, want %q", refusal, got, want)
		}
	}
}

// The sentence never says "cannot act": that belongs to the cannotAct field, so no older page shows it beside On.
func TestStuckReason_neverSaysCannotAct(t *testing.T) {
	for _, code := range []string{"0", "1", "2", "3", "4"} {
		if got := stuckReason("HealthStaysUnderOne(limit=" + code + ", healthFactor=0.97)"); strings.Contains(got, "cannot act") {
			t.Errorf("limit %s: %q", code, got)
		}
	}
}

// The owner turned the guarded stock off for good (a slice cap of 0 can never rise): the committed ABI's own
// StockOff revert, decoded, gives cannotAct "stockOff".
func TestCannotActCause_stockOff_fromTheCommittedABI(t *testing.T) {
	f, err := os.Open("../../../config/abi/TutelaGuard.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	guardABI, err := abi.JSON(f)
	if err != nil {
		t.Fatal(err)
	}
	data := crypto.Keccak256([]byte("StockOff(uint256)"))[:4]
	data = append(data, common.LeftPadBytes(big.NewInt(5).Bytes(), 32)...)
	if got := cannotActCause(DecodeRevert(guardABI, data)); got != "stockOff" {
		t.Errorf("cannotActCause = %q (refusal %q), want stockOff", got, DecodeRevert(guardABI, data))
	}
}
