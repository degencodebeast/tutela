package server_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

type historyReader struct {
	fakeReader
	complete bool
}

func (r historyReader) Read(context.Context, common.Address) (loan.View, error) {
	return loan.View{HasLoan: false, HistoryComplete: r.complete}, nil
}

// The loan answer says in words whether the past activity was all read. A view that never said anything reads as "reading".
func TestLoanRoute_carriesTheHistoryState(t *testing.T) {
	for name, tc := range map[string]struct {
		complete bool
		want     string
	}{"complete": {true, "complete"}, "reading": {false, "reading"}} {
		t.Run(name, func(t *testing.T) {
			_, body := get(t, server.New(deployedCfg(), historyReader{complete: tc.complete}), "/api/loan/0x00000000000000000000000000000000000b0b02")
			var out map[string]any
			if err := json.Unmarshal([]byte(body), &out); err != nil {
				t.Fatal(err)
			}
			if out["history"] != tc.want {
				t.Errorf("history = %v, want %q (body %s)", out["history"], tc.want, body)
			}
		})
	}
}
