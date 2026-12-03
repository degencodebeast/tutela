package keeper_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
)

func TestProtectOnce_noRule_reportsTheGuardsRefusalAndSendsNothing(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	eth := ethclient.NewClient(client)
	nonceBefore, err := eth.NonceAt(ctx, fork.KeeperAccount, nil)
	if err != nil {
		t.Fatal(err)
	}

	result, err := keeper.ProtectOnce(ctx, client, cfg, common.HexToAddress("0x000000000000000000000000000000000000dEaD"))
	if err != nil {
		t.Fatalf("keeper: %v", err)
	}
	if !strings.HasPrefix(result.RevertReason, "RuleOff(") || result.TxHash != (common.Hash{}) {
		t.Errorf("result %+v, want the guard's RuleOff refusal and no transaction", result)
	}
	nonceAfter, _ := eth.NonceAt(ctx, fork.KeeperAccount, nil)
	if nonceAfter != nonceBefore {
		t.Errorf("keeper nonce %d -> %d: a call that would fail was sent", nonceBefore, nonceAfter)
	}
}

// The keeper sends the same three-argument protect it simulated: protect(borrower, zeroTip, maxRepay), to the
// guard of the shared config. The old two-argument form has another selector and the real guard would revert it.
func TestProtectOnce_sendsTheThreeArgumentProtect_thatItSimulated(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var simulated, sent string
	var sentTo string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var msg struct {
			To    string `json:"to"`
			Data  string `json:"data"`
			Input string `json:"input"`
		}
		if len(req.Params) > 0 {
			_ = json.Unmarshal(req.Params[0], &msg)
		}
		result := `"0x"`
		mu.Lock()
		switch req.Method {
		case "web3_clientVersion":
			result = `"anvil/v1"`
		case "eth_call":
			simulated = msg.Data + msg.Input
		case "eth_sendTransaction":
			sent, sentTo = msg.Data+msg.Input, msg.To
			result = `"0x` + strings.Repeat("ab", 32) + `"`
		case "eth_getTransactionReceipt":
			result = `{"transactionHash":"0x` + strings.Repeat("ab", 32) + `","transactionIndex":"0x0","blockHash":"0x` + strings.Repeat("cd", 32) +
				`","blockNumber":"0x1","from":"0x0000000000000000000000000000000000000001","to":"0x0000000000000000000000000000000000000002",` +
				`"cumulativeGasUsed":"0x1","gasUsed":"0x1","contractAddress":null,"logs":[],"logsBloom":"0x` + strings.Repeat("00", 256) +
				`","status":"0x1","effectiveGasPrice":"0x1","type":"0x0"}`
		}
		mu.Unlock()
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)

	borrower := common.HexToAddress("0x00000000000000000000000000000000000b0b02")
	result, err := keeper.ProtectOnce(context.Background(), client, cfg, borrower)
	if err != nil || result.RevertReason != "" {
		t.Fatalf("result %+v err %v", result, err)
	}
	mu.Lock()
	defer mu.Unlock()
	data := common.FromHex(sent)
	want := crypto.Keccak256([]byte("protect(address,bool,uint256)"))[:4]
	if len(data) != 4+3*32 || common.Bytes2Hex(data[:4]) != common.Bytes2Hex(want) {
		t.Fatalf("sent %x: want the selector %x and 3 words", data, want)
	}
	if sent != simulated {
		t.Errorf("sent %s differs from the simulated call %s", sent, simulated)
	}
	if common.HexToAddress(sentTo) != cfg.Guard {
		t.Errorf("sent to %s, want the configured guard %s", sentTo, cfg.Guard)
	}
	if common.BytesToAddress(data[4:36]) != borrower {
		t.Errorf("borrower word %x", data[4:36])
	}
}
