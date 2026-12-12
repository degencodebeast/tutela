package loan_test

import (
	"bytes"
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/logindex"
)

// historyChain is a stub node: a spoke that answers the account and reserve reads, a guard whose protect would succeed, and
// a log store with the guard's Receipt and the spoke's LiquidationCall logs. It counts the log queries.
type historyChain struct {
	t        *testing.T
	cfg      config.Config
	mu       sync.Mutex
	head     uint64
	logs     []string // JSON log objects with a "blockNumber" the filter reads
	logBlock []uint64
	failLogs func(from, to uint64) bool
	logCalls int
	hasLoan  bool
	// logErr, when set, is the JSON-RPC error body every log query answers (a refusal).
	logErr string
	// txReceipts answers eth_getTransactionReceipt by lower-case transaction hash; a hash not in it answers null.
	txReceipts   map[string]string
	methods      map[string]int
	hangReceipts bool
}

var reserveOutputs = func() abi.Arguments {
	a, err := abi.JSON(strings.NewReader(`[{"type":"function","name":"getReserve","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],
	 "outputs":[{"name":"","type":"tuple","components":[
	  {"name":"underlying","type":"address"},{"name":"hub","type":"address"},{"name":"assetId","type":"uint16"},
	  {"name":"decimals","type":"uint8"},{"name":"collateralRisk","type":"uint24"},{"name":"flags","type":"uint8"},
	  {"name":"dynamicConfigKey","type":"uint32"}]}]}]`))
	if err != nil {
		panic(err)
	}
	return a.Methods["getReserve"].Outputs
}()

var getReserveSelector = crypto.Keccak256([]byte("getReserve(uint256)"))[:4]

func (c *historyChain) call(data []byte) string {
	switch {
	case bytes.HasPrefix(data, loan.SpokeABI.Methods["getUserAccountData"].ID):
		borrowCount := int64(0)
		if c.hasLoan {
			borrowCount = 1
		}
		out, err := loan.SpokeABI.Methods["getUserAccountData"].Outputs.Pack(loan.AccountData{
			RiskPremium: big.NewInt(0), AvgCollateralFactor: big.NewInt(0), HealthFactor: big.NewInt(1.37e18), TotalCollateralValue: big.NewInt(0),
			TotalDebtValueRay: big.NewInt(0), ActiveCollateralCount: big.NewInt(1), BorrowCount: big.NewInt(borrowCount),
		})
		if err != nil {
			c.t.Fatal(err)
		}
		return `"0x` + common.Bytes2Hex(out) + `"`
	case bytes.HasPrefix(data, getReserveSelector):
		out, err := reserveOutputs.Pack(struct {
			Underlying       common.Address
			Hub              common.Address
			AssetId          uint16
			Decimals         uint8
			CollateralRisk   *big.Int
			Flags            uint8
			DynamicConfigKey uint32
		}{Decimals: 8, CollateralRisk: big.NewInt(0)})
		if err != nil {
			c.t.Fatal(err)
		}
		return `"0x` + common.Bytes2Hex(out) + `"`
	}
	return `"0x"` // protect would succeed
}

func (c *historyChain) client() *rpc.Client {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params []any           `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.methods == nil {
			c.methods = map[string]int{}
		}
		c.methods[req.Method]++
		reply := func(result string) {
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
		}
		switch req.Method {
		case "eth_blockNumber":
			reply(`"0x` + new(big.Int).SetUint64(c.head).Text(16) + `"`)
		case "eth_call":
			msg := req.Params[0].(map[string]any)
			field := "data"
			if _, ok := msg["input"]; ok {
				field = "input"
			}
			reply(c.call(common.Hex2Bytes(strings.TrimPrefix(msg[field].(string), "0x"))))
		case "eth_getTransactionReceipt":
			if c.hangReceipts {
				c.mu.Unlock()
				<-r.Context().Done()
				c.mu.Lock()
				return
			}
			if v, ok := c.txReceipts[strings.ToLower(req.Params[0].(string))]; ok {
				reply(v)
			} else {
				reply(`null`)
			}
		case "eth_getLogs":
			c.logCalls++
			if c.logErr != "" {
				_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":` + c.logErr + `}`))
				return
			}
			filter := req.Params[0].(map[string]any)
			from, _ := new(big.Int).SetString(filter["fromBlock"].(string)[2:], 16)
			to, _ := new(big.Int).SetString(filter["toBlock"].(string)[2:], 16)
			if c.failLogs != nil && c.failLogs(from.Uint64(), to.Uint64()) {
				_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":-32000,"message":"upstream https://secret-node.example/key failed"}}`))
				return
			}
			var out []string
			for i, l := range c.logs {
				if b := c.logBlock[i]; b >= from.Uint64() && b <= to.Uint64() && b <= c.head {
					out = append(out, l)
				}
			}
			reply(`[` + strings.Join(out, ",") + `]`)
		default:
			reply(`"0x"`)
		}
	}))
	c.t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		c.t.Fatal(err)
	}
	c.t.Cleanup(client.Close)
	return client
}

func (c *historyChain) calls() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.logCalls
}

var (
	histBorrower = common.HexToAddress("0x00000000000000000000000000000000000b0b02")
	histCaller   = common.HexToAddress("0x00000000000000000000000000000000000ca11e")
	histLiq      = common.HexToAddress("0x00000000000000000000000000000000000114d1")
)

// addReceipt stores one guard Receipt log of histBorrower at the block; amounts are 1000+i so a swap of two fields shows.
func (c *historyChain) addReceipt(block uint64, tx byte, hfAfter int64) {
	event := c.cfg.GuardABI.Events["Receipt"]
	values := make([]any, 0, 12)
	for i := 0; i < 10; i++ {
		values = append(values, big.NewInt(int64(1000+i)))
	}
	values = append(values, big.NewInt(1.105e18), big.NewInt(hfAfter))
	data, err := event.Inputs.NonIndexed().Pack(values...)
	if err != nil {
		c.t.Fatal(err)
	}
	topics, _ := json.Marshal([]string{event.ID.Hex(), common.BytesToHash(histBorrower.Bytes()).Hex(), common.BigToHash(big.NewInt(5)).Hex(), common.BytesToHash(histCaller.Bytes()).Hex()})
	c.logs = append(c.logs, `{"address":"`+c.cfg.Guard.Hex()+`","topics":`+string(topics)+`,"data":"0x`+common.Bytes2Hex(data)+
		`","blockNumber":"0x`+new(big.Int).SetUint64(block).Text(16)+`","transactionHash":"0x`+hex64(string([]byte{'a', "0123456789abcdef"[tx]}))+
		`","transactionIndex":"0x0","blockHash":"0x`+hex64("cd")+`","logIndex":"0x1","removed":false}`)
	c.logBlock = append(c.logBlock, block)
}

func (c *historyChain) addLiquidation(block uint64, tx byte) {
	topics, _ := json.Marshal([]string{
		crypto.Keccak256Hash([]byte(liquidationSig)).Hex(), common.BigToHash(big.NewInt(3)).Hex(), common.BigToHash(big.NewInt(7)).Hex(),
		common.BytesToHash(histBorrower.Bytes()).Hex(),
	})
	c.logs = append(c.logs, `{"address":"`+c.cfg.Spoke.Hex()+`","topics":`+string(topics)+`,"data":"0x`+common.Bytes2Hex(liquidationData(histLiq, 4242, 5151))+
		`","blockNumber":"0x`+new(big.Int).SetUint64(block).Text(16)+`","transactionHash":"0x`+hex64(string([]byte{'b', "0123456789abcdef"[tx]}))+
		`","transactionIndex":"0x0","blockHash":"0x`+hex64("cd")+`","logIndex":"0x2","removed":false}`)
	c.logBlock = append(c.logBlock, block)
}

func newHistoryChain(t *testing.T, head uint64) (*historyChain, config.Config) {
	t.Helper()
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	c := &historyChain{t: t, cfg: cfg, head: cfg.DeployBlock + head, hasLoan: true}
	return c, cfg
}

// A loan read makes no log query. The index has read the chain once; three page reads later the node has seen no more log
// queries, and the view holds the receipt and the liquidation of that borrower with every field.
func TestRead_makesNoLogQuery_andShowsWhatTheIndexHolds(t *testing.T) {
	chain, cfg := newHistoryChain(t, 1_000_000) // a million blocks past the deploy block
	chain.addReceipt(cfg.DeployBlock+3, 1, 1.2345e18)
	chain.addLiquidation(cfg.DeployBlock+900_000, 2)
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	filled := chain.calls()
	if filled < 100 {
		t.Fatalf("%d log queries for a million blocks, want at least 100 bounded ranges", filled)
	}
	for i := 0; i < 3; i++ {
		v, err := reader.Read(context.Background(), histBorrower)
		if err != nil {
			t.Fatal(err)
		}
		if !v.HistoryComplete || len(v.Receipts) != 1 || v.Liquidation == nil {
			t.Fatalf("view %+v, want complete history with one receipt and a liquidation", v)
		}
		got := v.Receipts[0]
		if got.Caller != histCaller || got.Borrower != histBorrower || got.StockReserveID != 5 || got.HealthFactor.Cmp(big.NewInt(1.2345e18)) != 0 ||
			got.Repay.Int64() != 1000 || got.Tip.Int64() != 1009 || got.StockDecimals != 8 {
			t.Errorf("receipt %+v", got)
		}
		if v.Liquidation.Liquidator != histLiq || v.Liquidation.DebtRepaid.Int64() != 4242 || v.Liquidation.CollateralSeized.Int64() != 5151 || v.Liquidation.StockDecimals != 8 {
			t.Errorf("liquidation %+v", v.Liquidation)
		}
		if v.HealthFactor == nil || v.HealthFactor.Cmp(big.NewInt(1.37e18)) != 0 {
			t.Errorf("health factor %v", v.HealthFactor)
		}
	}
	if chain.calls() != filled {
		t.Fatalf("page reads made %d log queries, want none", chain.calls()-filled)
	}
}

// Another borrower's logs never show on this page.
func TestRead_showsOnlyTheBorrowersOwnLogs(t *testing.T) {
	chain, cfg := newHistoryChain(t, 100)
	chain.addReceipt(cfg.DeployBlock+3, 1, 1.2e18)
	chain.addLiquidation(cfg.DeployBlock+4, 2)
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	v, err := reader.Read(context.Background(), common.HexToAddress("0x000000000000000000000000000000000000ffff"))
	if err != nil {
		t.Fatal(err)
	}
	if len(v.Receipts) != 0 || v.Liquidation != nil || !v.HistoryComplete {
		t.Fatalf("view %+v, want nothing for a stranger, and a complete history", v)
	}
}

// A liquidation mined after the index's last pass: the index still calls itself complete (its pass reached the head it saw), but not the
// head of this read. The view must say the history is not complete, never "no liquidation"; after the next pass it shows the liquidation.
func TestRead_aBlockPastTheIndex_isNotACompleteHistory(t *testing.T) {
	chain, cfg := newHistoryChain(t, 100)
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	chain.mu.Lock()
	chain.head++
	chain.mu.Unlock()
	chain.addLiquidation(chain.head, 2)
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil {
		t.Fatal(err)
	}
	if v.HistoryComplete || v.Liquidation != nil {
		t.Fatalf("complete=%v liquidation=%v: a block past the index is not a complete history", v.HistoryComplete, v.Liquidation)
	}
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if v, err = reader.Read(context.Background(), histBorrower); err != nil || !v.HistoryComplete || v.Liquidation == nil {
		t.Fatalf("after the next pass: err %v complete %v liquidation %v, want both", err, v.HistoryComplete, v.Liquidation)
	}
}

// A log failure never takes down the health factor or the protect check. The view says the history is not complete.
func TestRead_aLogFailureKeepsTheAccountRead_andSaysTheHistoryIsNotComplete(t *testing.T) {
	chain, cfg := newHistoryChain(t, 100)
	chain.failLogs = func(from, to uint64) bool { return true }
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	err := idx.Sync(context.Background())
	if err == nil {
		t.Fatal("the failed log query must be an error of the pass")
	}
	if strings.Contains(err.Error(), "secret-node") {
		t.Fatalf("error holds the node's text: %v", err)
	}
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil {
		t.Fatalf("a log failure took down the read: %v", err)
	}
	if v.HistoryComplete || !v.HasLoan || v.HealthFactor == nil {
		t.Fatalf("view %+v, want the account read with an incomplete history", v)
	}
}

// A receipt found before the fill is complete shows at once, and the view still says the history is not complete.
func TestRead_aFoundReceiptShowsBeforeTheHistoryIsComplete(t *testing.T) {
	chain, cfg := newHistoryChain(t, 50_000)
	chain.addReceipt(cfg.DeployBlock+3, 1, 1.2e18)
	chain.failLogs = func(from, to uint64) bool { return to >= cfg.DeployBlock+20_000 }
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	_ = idx.Sync(context.Background())
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil {
		t.Fatal(err)
	}
	if v.HistoryComplete || len(v.Receipts) != 1 {
		t.Fatalf("view complete=%v receipts=%d, want one receipt and an incomplete history", v.HistoryComplete, len(v.Receipts))
	}
}

// A reader that has no index, or an index that has read nothing, never says the history is complete.
func TestRead_withNoReadHistory_isNeverComplete(t *testing.T) {
	chain, cfg := newHistoryChain(t, 100)
	client := chain.client()
	plain, err := loan.NewReader(client, cfg).Read(context.Background(), histBorrower)
	if err != nil || plain.HistoryComplete {
		t.Fatalf("no index: err %v complete %v", err, plain.HistoryComplete)
	}
	reader := loan.NewReader(client, cfg)
	reader.EnableHistory(loan.HistoryOptions{})
	fresh, err := reader.Read(context.Background(), histBorrower)
	if err != nil || fresh.HistoryComplete {
		t.Fatalf("unread index: err %v complete %v", err, fresh.HistoryComplete)
	}
}

// Every log query is refused (the hosted node's 10-block limit, as a JSON-RPC range error): the loan read still answers with the
// account read, and says the history is not complete.
func TestRead_everyLogQueryRefused_stillAnswers(t *testing.T) {
	chain, cfg := newHistoryChain(t, 5_000)
	chain.logErr = `{"code":-32701,"message":"exceed maximum block range: 10"}`
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{Range: 10})
	for i := 0; i < 3; i++ {
		_ = idx.Sync(context.Background())
	}
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil {
		t.Fatalf("the loan read failed: %v", err)
	}
	if v.HistoryComplete || !v.HasLoan || v.HealthFactor == nil || !v.ProtectCheck.WouldSucceed {
		t.Fatalf("view %+v, want the full account read with an incomplete history", v)
	}
}

// receiptJSON is the main node's answer for the transaction of the stored log i, holding that log, with its data changed when tamper is set.
func (c *historyChain) receiptJSON(i int, tamper bool) string {
	var l map[string]any
	_ = json.Unmarshal([]byte(c.logs[i]), &l)
	if tamper {
		l["data"] = "0x" + strings.Repeat("00", 32)
	}
	body, _ := json.Marshal([]any{l})
	return `{"status":"0x1","cumulativeGasUsed":"0x1","gasUsed":"0x1","logsBloom":"0x` + strings.Repeat("00", 256) + `","logs":` + string(body) +
		`,"transactionHash":` + mustJSON(l["transactionHash"]) + `,"blockHash":` + mustJSON(l["blockHash"]) + `,"blockNumber":` + mustJSON(l["blockNumber"]) + `,"transactionIndex":"0x0","type":"0x2"}`
}

func mustJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

func logTx(c *historyChain, i int) string {
	var l map[string]any
	_ = json.Unmarshal([]byte(c.logs[i]), &l)
	return strings.ToLower(l["transactionHash"].(string))
}

// A log from a log node is a hint: the background pass shows it only after the main node's receipt of its transaction holds the same
// log. A page read makes no confirmation call. Only an unconfirmed log of THIS borrower makes THIS page "reading".
func TestRead_logsFromALogNodeAreConfirmedInTheBackground_notInThePage(t *testing.T) {
	logChain, cfg := newHistoryChain(t, 200)
	logChain.addReceipt(cfg.DeployBlock+3, 1, 1.2e18)
	logChain.addLiquidation(cfg.DeployBlock+4, 2)
	logChain.addReceipt(cfg.DeployBlock+5, 3, 1.3e18)
	mainChain, _ := newHistoryChain(t, 200)
	mainChain.logs, mainChain.logBlock = logChain.logs, logChain.logBlock
	mainChain.txReceipts = map[string]string{logTx(logChain, 0): logChain.receiptJSON(0, false), logTx(logChain, 1): logChain.receiptJSON(1, true)}
	// the third log's transaction is unknown to the main node

	reader := loan.NewReader(mainChain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{LogNodes: []logindex.Node{ethclient.NewClient(logChain.client())}})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	asked := mainChain.methods["eth_getTransactionReceipt"]
	if asked != 3 {
		t.Fatalf("the pass asked %d receipts, want 3", asked)
	}
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil {
		t.Fatal(err)
	}
	if mainChain.methods["eth_getTransactionReceipt"] != asked {
		t.Fatal("the page read made a confirmation call")
	}
	if len(v.Receipts) != 1 || v.Receipts[0].BlockNumber != cfg.DeployBlock+3 || v.Liquidation != nil || v.HistoryComplete {
		t.Fatalf("view %+v, want only the confirmed receipt and a history that is still reading", v)
	}
	other, err := reader.Read(context.Background(), common.HexToAddress("0x000000000000000000000000000000000000ffff"))
	if err != nil || !other.HistoryComplete {
		t.Fatalf("another borrower: err %v complete %v: a pending log of one borrower must not hold another's page", err, other.HistoryComplete)
	}
}

// A hung main node cannot fail the page: the page makes no confirmation call at all.
func TestRead_aHungConfirmationNeverFailsThePage(t *testing.T) {
	logChain, cfg := newHistoryChain(t, 200)
	for k := 0; k < 40; k++ {
		logChain.addReceipt(cfg.DeployBlock+uint64(k)+1, byte(k%15), 1.2e18)
	}
	mainChain, _ := newHistoryChain(t, 200)
	mainChain.hangReceipts = true
	reader := loan.NewReader(mainChain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{LogNodes: []logindex.Node{ethclient.NewClient(logChain.client())}})
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_ = idx.Sync(ctx) // the pass may be cut; the page must not care
	started := time.Now()
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil || v.HistoryComplete || !v.HasLoan {
		t.Fatalf("err %v view %+v", err, v)
	}
	if time.Since(started) > time.Second {
		t.Fatal("the page waited for a confirmation")
	}
}

// A Receipt-shaped log from any contract but the guard (or a LiquidationCall from any but the spoke) is never stored.
func TestRead_aLogFromTheWrongEmitterIsNeverStored(t *testing.T) {
	chain, cfg := newHistoryChain(t, 100)
	chain.addReceipt(cfg.DeployBlock+3, 1, 1.2e18)
	chain.addLiquidation(cfg.DeployBlock+4, 2)
	for k := range chain.logs {
		chain.logs[k] = strings.Replace(chain.logs[k], `"address":"`+cfg.Guard.Hex(), `"address":"0x00000000000000000000000000000000deadbeef`, 1)
		chain.logs[k] = strings.Replace(chain.logs[k], `"address":"`+cfg.Spoke.Hex(), `"address":"0x00000000000000000000000000000000deadbeef`, 1)
	}
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil || len(v.Receipts) != 0 || v.Liquidation != nil {
		t.Fatalf("err %v view %+v: a log from the wrong emitter was shown", err, v)
	}
}

// RPC calls, counted. The index needs: per idle pass one block number on the main node, plus one on the log node when there is one;
// a pass where the head moved adds one log query on the node that answers. A page read makes no log query: one block number (the head the history must
// cover to count as complete), one account read, one protect simulation and one reserve read per stock held in a receipt or liquidation (all on the main node).
func TestCallCounts_ofAnIdlePassAndOfOnePageRead(t *testing.T) {
	chain, cfg := newHistoryChain(t, 100)
	chain.addReceipt(cfg.DeployBlock+3, 1, 1.2e18)
	reader := loan.NewReader(chain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	chain.methods = map[string]int{}
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	// idle: the head did not move, so the pass asks the main node (which is also the log node here) for the head once and reads no logs
	if got := chain.methods["eth_blockNumber"]; got != 1 || chain.methods["eth_getLogs"] != 0 {
		t.Fatalf("idle pass: %v", chain.methods)
	}
	chain.methods = map[string]int{}
	if _, err := reader.Read(context.Background(), histBorrower); err != nil {
		t.Fatal(err)
	}
	if chain.methods["eth_getLogs"] != 0 || chain.methods["eth_blockNumber"] != 1 || chain.methods["eth_call"] != 3 {
		t.Fatalf("page read: %v, want 1 block number and 3 eth_calls (account, one reserve, protect check) and nothing else", chain.methods)
	}
}

// A confirmed receipt is not deleted because the log node later answers empty on an overlap re-read (Base): it stays while the main node's
// receipt still holds it.
func TestRead_aConfirmedReceiptSurvivesAnEmptyReReadWhileTheMainNodeHasIt(t *testing.T) {
	logChain, cfg := newHistoryChain(t, 300)
	cfg.Mode = config.ModeMainnet
	logChain.addReceipt(cfg.DeployBlock+3, 1, 1.2e18)
	mainChain, _ := newHistoryChain(t, 300)
	mainChain.logs, mainChain.logBlock = logChain.logs, logChain.logBlock
	mainChain.txReceipts = map[string]string{logTx(logChain, 0): logChain.receiptJSON(0, false)}
	reader := loan.NewReader(mainChain.client(), cfg)
	idx := reader.EnableHistory(loan.HistoryOptions{LogNodes: []logindex.Node{ethclient.NewClient(logChain.client())}})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if v, err := reader.Read(context.Background(), histBorrower); err != nil || len(v.Receipts) != 1 {
		t.Fatalf("setup: err %v receipts %d", err, len(v.Receipts))
	}
	logChain.mu.Lock()
	logChain.logs, logChain.logBlock = nil, nil
	logChain.head += 10
	logChain.mu.Unlock()
	mainChain.mu.Lock()
	mainChain.head += 10
	mainChain.mu.Unlock()
	_ = idx.Sync(context.Background())
	v, err := reader.Read(context.Background(), histBorrower)
	if err != nil || len(v.Receipts) != 1 {
		t.Fatalf("err %v receipts %d, want the confirmed receipt kept", err, len(v.Receipts))
	}
}

// "Complete" needs a good pass within a few polls: 20 s on Base, 10 s on a fork, and never shorter than 3 polls, so a slow allowed poll
// cannot flip it for good.
func TestHistoryStaleAfter(t *testing.T) {
	for _, tc := range []struct {
		mode config.Mode
		poll time.Duration
		want time.Duration
	}{
		{config.ModeMainnet, 2 * time.Second, 20 * time.Second},
		{config.ModeFork, 250 * time.Millisecond, 10 * time.Second},
		{config.ModeMainnet, time.Minute, 3 * time.Minute},
		{config.ModeFork, 5 * time.Second, 15 * time.Second},
	} {
		if got := loan.HistoryStaleAfter(tc.mode, tc.poll); got != tc.want {
			t.Errorf("%s %v: got %v, want %v", tc.mode, tc.poll, got, tc.want)
		}
	}
}
