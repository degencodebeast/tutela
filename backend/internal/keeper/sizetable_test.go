package keeper

import (
	"encoding/json"
	"math/big"
	"os"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// sizeTable is testdata/size-table.json: the shared input table for the size search. The forge mirror of size()
// (contracts/test/pools/KeeperSizeMirror.sol) runs the same rows in contracts/test/KeeperSizeTable.t.sol, and
// scripts/keeper-mirror.test.sh compares what the two sides send.
type sizeTable struct {
	Rows []struct {
		Name       string `json:"name"`
		BudgetLeft int64  `json:"budgetLeft"`
		Repay      int64  `json:"repay"`
		MinRepay   int64  `json:"minRepay"`
		PassMax    int64  `json:"passMax"`
		Over       string `json:"over"`
		At         []struct {
			Size   int64  `json:"size"`
			Result string `json:"result"`
		} `json:"at"`
		Send int64 `json:"send"`
	} `json:"rows"`
}

// Each row: the keeper's size() with the row's simulated results sends the row's size, or nothing for 0.
func TestSizeTable_keeperSendsWhatTheSharedTableSays(t *testing.T) {
	path := os.Getenv("KEEPER_SIZE_TABLE")
	if path == "" {
		path = "testdata/size-table.json"
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var table sizeTable
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	if len(table.Rows) == 0 {
		t.Fatal("the size table has no rows")
	}
	for _, row := range table.Rows {
		r := newRig(t)
		b := addr(9)
		r.f.under(b)
		br := r.f.borrower[b]
		left := row.BudgetLeft
		if left == 0 {
			left = row.Repay
		}
		br.BudgetLeft = big.NewInt(left)
		r.f.borrower[b] = br
		r.f.params.MinRepay = big.NewInt(row.MinRepay)
		r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
			return Plan{Repay: big.NewInt(row.Repay), Tip: big.NewInt(800_000)}, loan.SimResult{OK: true}
		}
		r.f.simulate = func(_ common.Address, _ bool, size *big.Int) loan.SimResult {
			result := "pass"
			if size.Cmp(big.NewInt(row.PassMax)) > 0 {
				result = row.Over
			}
			for _, a := range row.At {
				if size.Cmp(big.NewInt(a.Size)) == 0 {
					result = a.Result
				}
			}
			if result == "pass" {
				return loan.SimResult{OK: true}
			}
			if result == "empty" {
				return loan.SimResult{Reason: "reverted without a reason", Empty: true}
			}
			return refuse(result, result+"(...)")
		}
		r.tick(2)
		got := "none"
		switch len(r.f.sent) {
		case 0:
		case 1:
			got = r.f.sent[0].max.String()
		default:
			t.Fatalf("%s: %d sends in one block", row.Name, len(r.f.sent))
		}
		t.Logf("size-table %s %s", row.Name, got)
		want := "none"
		if row.Send != 0 {
			want = big.NewInt(row.Send).String()
		}
		if got != want {
			t.Errorf("%s: sent %s, the table says %s", row.Name, got, want)
		}
		if len(r.f.sims) == 0 || r.f.sims[0].max.Cmp(big.NewInt(left)) != 0 {
			t.Errorf("%s: the first simulation is not the budget left %d", row.Name, left)
		}
	}
}
