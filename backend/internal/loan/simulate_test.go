package loan

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"
)

// stubCall answers every eth_call with the given JSON-RPC body part.
func stubCall(t *testing.T, body string) *ethclient.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID json.RawMessage `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,` + body + `}`))
	}))
	t.Cleanup(srv.Close)
	c, err := ethclient.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

func TestSimulateCall_emptyDataRevert_isFlaggedEmpty_notAGuardRefusal(t *testing.T) {
	eth := stubCall(t, `"error":{"code":3,"message":"execution reverted"}`)
	guard := common.HexToAddress("0x00000000000000000000000000000000000000a1")
	res, err := SimulateCall(context.Background(), eth, nil, SimulationCaller(), guard, []byte{1})
	if err != nil {
		t.Fatal(err)
	}
	if res.OK || !res.Empty || res.Name != "" {
		t.Errorf("result %+v, want an empty-data revert with no name", res)
	}
}

func TestSimulateCall_customError_givesItsName(t *testing.T) {
	if got := RevertName("InCooldown(endsAt=1700000000)"); got != "InCooldown" {
		t.Errorf("name %q", got)
	}
	if got := RevertName("reverted without a reason"); got != "" {
		t.Errorf("name %q for an empty revert", got)
	}
	if got := RevertName("reverted with unknown error 0x82b42900"); got != "unknown" {
		t.Errorf("name %q", got)
	}
}

func TestSimulateCall_transportFailure_isAnErrorNotARevert(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) }))
	defer srv.Close()
	eth, _ := ethclient.Dial(srv.URL)
	g := common.HexToAddress("0x00000000000000000000000000000000000000a1")
	if _, err := SimulateCall(context.Background(), eth, nil, SimulationCaller(), g, []byte{1}); err == nil {
		t.Error("a 500 answer became a result")
	}
}
