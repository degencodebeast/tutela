package keeper

import (
	"context"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/rpc"
)

// No configured URL (main RPC, backup RPC, heartbeat, alert) reaches the log, including on the error paths where a
// failed request would print it. The URLs point at a closed local port and carry marker words in their paths.
func TestLogs_neverHoldAnyConfiguredURL_onErrorPaths(t *testing.T) {
	urls := map[string]string{
		"main": "http://127.0.0.1:1/rpc/MARKMAIN", "backup": "http://127.0.0.1:1/rpc/MARKBACKUP",
		"heartbeat": "http://127.0.0.1:1/hb/MARKBEAT", "alert": "http://127.0.0.1:1/alert/MARKALERT",
	}
	var logs []string
	logf := func(f string, a ...any) { logs = append(logs, sprintf(f, a...)) }

	// RPC failure path: both nodes dead, the down alert posts to a dead alert URL.
	var clients []*rpc.Client
	for _, k := range []string{"main", "backup"} {
		c, err := rpc.Dial(urls[k])
		if err != nil {
			t.Fatal(err)
		}
		clients = append(clients, c)
	}
	set := DefaultSettings()
	set.DownAfter = 1
	down := New(&RealChain{clients: clients, cfg: stubConfig(t), maxCost: DefaultMaxCostWei, callTimeout: time.Second}, set, NewWebhookAlerter(urls["alert"], time.Second), NewHTTPHeartbeat(urls["heartbeat"], time.Second), logf)
	_ = down.Tick(context.Background())

	// Healthy chain, low balance and a dead heartbeat: the low-gas alert and the heartbeat both fail.
	f := newFake()
	f.balance = big.NewInt(1)
	set.HeartbeatEvery = 0
	healthy := New(f, set, NewWebhookAlerter(urls["alert"], time.Second), NewHTTPHeartbeat(urls["heartbeat"], time.Second), logf)
	f.block(2)
	_ = healthy.Tick(context.Background())

	text := strings.Join(logs, "\n")
	if !strings.Contains(text, "ALERT") || !strings.Contains(text, "heartbeat failed") {
		t.Fatalf("the error paths did not run:\n%s", text)
	}
	for _, bad := range []string{"MARKMAIN", "MARKBACKUP", "MARKBEAT", "MARKALERT", "127.0.0.1", "rpc/", "/hb/", "/alert/"} {
		if strings.Contains(text, bad) {
			t.Errorf("the log holds %q:\n%s", bad, text)
		}
	}
}

func TestEnv_missing_namesOnlyVariables(t *testing.T) {
	e, _ := ReadEnv(func(k string) string {
		if k == KeyFileVar {
			return "/k"
		}
		return ""
	})
	m := strings.Join(e.Missing(), ",")
	if m != HeartbeatURLVar+","+AlertURLVar {
		t.Errorf("missing %q", m)
	}
}
