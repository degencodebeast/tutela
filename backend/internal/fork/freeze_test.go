package fork_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
)

func word(v *big.Int) string { return common.Bytes2Hex(common.LeftPadBytes(v.Bytes(), 32)) }

// FreezeReserve freezes one reserve through the spoke's own config setter. The access manager answers "allowed" only while the
// setter runs, and its own code is put back after. This test reads the calls from a recording node.
func TestFreezeReserve_setsTheFrozenFlagThroughTheSetter_andRestoresTheAuthorityCode(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	authority := common.HexToAddress("0x00000000000000000000000000000000000a07a0")
	original := "0x6080deadbeef"
	var mu sync.Mutex
	var codes []string // "address=code", in order
	var sends []string
	configReads := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		result := `null`
		mu.Lock()
		switch req.Method {
		case "web3_clientVersion":
			result = `"anvil/v1"`
		case "anvil_nodeInfo":
			result = `{"currentBlockNumber":"0x1"}`
		case "eth_getCode":
			result = `"` + original + `"`
		case "anvil_setCode":
			var a, c string
			_ = json.Unmarshal(req.Params[0], &a)
			_ = json.Unmarshal(req.Params[1], &c)
			codes = append(codes, strings.ToLower(a)+"="+c)
		case "eth_call":
			var msg struct{ Data string }
			_ = json.Unmarshal(req.Params[0], &msg)
			switch msg.Data[:10] {
			case "0x" + common.Bytes2Hex(crypto.Keccak256([]byte("authority()"))[:4]):
				result = `"0x` + common.Bytes2Hex(common.LeftPadBytes(authority.Bytes(), 32)) + `"`
			case "0x" + common.Bytes2Hex(crypto.Keccak256([]byte("getReserveConfig(uint256)"))[:4]):
				frozen := big.NewInt(0)
				if configReads > 0 {
					frozen = big.NewInt(1)
				}
				configReads++
				// collateralRisk 7, paused 0, frozen, borrowable 1, receiveSharesEnabled 0
				result = `"0x` + word(big.NewInt(7)) + word(big.NewInt(0)) + word(frozen) + word(big.NewInt(1)) + word(big.NewInt(0)) + `"`
			default:
				result = `"0x"`
			}
		case "eth_sendTransaction":
			var msg struct{ To, Data string }
			_ = json.Unmarshal(req.Params[0], &msg)
			sends = append(sends, strings.ToLower(msg.To)+"="+msg.Data)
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

	if err := fork.FreezeReserve(context.Background(), client, cfg, big.NewInt(5)); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(codes) != 2 || !strings.HasPrefix(codes[0], strings.ToLower(authority.Hex())+"=0x") || codes[0] == strings.ToLower(authority.Hex())+"="+original {
		t.Fatalf("the access manager is first given a stand-in: %v", codes)
	}
	if codes[1] != strings.ToLower(authority.Hex())+"="+original {
		t.Errorf("the access manager's own code is put back: %v", codes)
	}
	want := "0x" + common.Bytes2Hex(crypto.Keccak256([]byte("updateReserveConfig(uint256,(uint24,bool,bool,bool,bool))"))[:4]) +
		word(big.NewInt(5)) + word(big.NewInt(7)) + word(big.NewInt(0)) + word(big.NewInt(1)) + word(big.NewInt(1)) + word(big.NewInt(0))
	if len(sends) != 1 || sends[0] != strings.ToLower(cfg.Spoke.Hex())+"="+want {
		t.Errorf("one setter call with the frozen flag set and the other fields kept: %v want %s", sends, want)
	}
}

func TestFreezeReserve_refusesMainnetMode(t *testing.T) {
	cfg := config.Config{Mode: config.ModeMainnet}
	if err := fork.FreezeReserve(context.Background(), nil, cfg, big.NewInt(5)); err == nil {
		t.Fatal("the freeze ran in mainnet mode")
	}
}

// A node that is not Anvil, or that does not answer anvil_nodeInfo, gets no call at all after the checks: no code swap, no send.
func TestFreezeReserve_refusesANodeThatIsNotAnAnvilFork_andWritesNothing(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	for name, version := range map[string]string{"not anvil": "geth/v1", "no nodeInfo": "anvil/v1"} {
		var mu sync.Mutex
		var after []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var req struct {
				ID     json.RawMessage `json:"id"`
				Method string          `json:"method"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			result := `null`
			mu.Lock()
			defer mu.Unlock()
			switch req.Method {
			case "web3_clientVersion":
				result = `"` + version + `"`
			case "anvil_nodeInfo":
				_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":-32601,"message":"no such method"}}`))
				return
			default:
				after = append(after, req.Method)
			}
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
		}))
		client, err := rpc.Dial(srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		if err := fork.FreezeReserve(context.Background(), client, cfg, big.NewInt(5)); err == nil {
			t.Errorf("%s: the freeze ran", name)
		}
		mu.Lock()
		if len(after) != 0 {
			t.Errorf("%s: calls after the refusal: %v", name, after)
		}
		mu.Unlock()
		client.Close()
		srv.Close()
	}
}

// The setter call fails: the access manager's own code is still put back, and the error is returned.
func TestFreezeReserve_setterFails_accessManagerCodeIsStillPutBack(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	authority := common.HexToAddress("0x00000000000000000000000000000000000a07a0")
	original := "0x6080deadbeef"
	var mu sync.Mutex
	var codes []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		result := `null`
		mu.Lock()
		defer mu.Unlock()
		switch req.Method {
		case "web3_clientVersion":
			result = `"anvil/v1"`
		case "anvil_nodeInfo":
			result = `{"currentBlockNumber":"0x1"}`
		case "eth_getCode":
			result = `"` + original + `"`
		case "anvil_setCode":
			var c string
			_ = json.Unmarshal(req.Params[1], &c)
			codes = append(codes, c)
		case "eth_sendTransaction":
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":-32000,"message":"reverted"}}`))
			return
		case "eth_call":
			var msg struct{ Data string }
			_ = json.Unmarshal(req.Params[0], &msg)
			if msg.Data[:10] == "0x"+common.Bytes2Hex(crypto.Keccak256([]byte("authority()"))[:4]) {
				result = `"0x` + common.Bytes2Hex(common.LeftPadBytes(authority.Bytes(), 32)) + `"`
			} else {
				result = `"0x` + word(big.NewInt(7)) + word(big.NewInt(0)) + word(big.NewInt(0)) + word(big.NewInt(1)) + word(big.NewInt(0)) + `"`
			}
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	if err := fork.FreezeReserve(context.Background(), client, cfg, big.NewInt(5)); err == nil {
		t.Fatal("a failed setter call returned no error")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(codes) != 2 || codes[1] != original {
		t.Errorf("the access manager's code is put back after a failed setter call: %v", codes)
	}
}
