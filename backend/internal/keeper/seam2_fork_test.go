package keeper_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/keepertest"
)

// nBlocks is N: the keeper sends within this many cycles after the loan is first under its trigger.
const nBlocks = 2

var hfAbove = big.NewInt(1.17e18)

// R19: nothing above the trigger; after the loan crosses, protect is sent within N blocks, from the keeper's own key, with the
// Builder Code suffix in the transaction that the chain recorded.
func TestSeam2_priceFallsAcrossTheTrigger_sendsWithinNBlocks_nothingBefore(t *testing.T) {
	e := setup(t)
	b := e.staged(t, hfAbove)
	nonce0 := e.nonce(t)
	e.tick(t)
	e.fall(t, 100) // 1% down: HF about 1.158, still above 1.15
	e.tick(t)
	if e.nonce(t) != nonce0 || len(e.receipts(t, b)) != 0 {
		t.Fatalf("the keeper sent with the loan above its trigger (health factor %s)", e.hf(t, b))
	}
	e.fall(t, 100) // HF about 1.146: under the trigger
	if hf := e.hf(t, b); hf.Cmp(fork.ArmedTrigger) >= 0 {
		t.Fatalf("health factor %s, the script did not cross the trigger", hf)
	}
	for i := 1; i <= nBlocks && len(e.receipts(t, b)) == 0; i++ {
		e.tick(t)
		e.market.Warp(e.ctx, 2)
	}
	rs := e.receipts(t, b)
	if len(rs) != 1 {
		t.Fatalf("receipts %d after %d cycles; keeper status %+v; log:\n%s", len(rs), nBlocks, e.rig.Keeper.Status(b), e.rig.Logs.Text())
	}
	if rs[0].Caller != e.rig.Address || rs[0].HealthFactor.Cmp(fork.ArmedTrigger) <= 0 {
		t.Errorf("receipt %+v, want the keeper as caller and a health factor after above the trigger", rs[0])
	}
	tx, _, err := e.eth.TransactionByHash(e.ctx, rs[0].TxHash)
	if err != nil {
		t.Fatal(err)
	}
	suffix, _ := keeper.BuilderCodeSuffix(e.cfg.BuilderCode.Value)
	if !bytes.HasSuffix(tx.Data(), suffix) {
		t.Error("the mined protect does not end with the Builder Code suffix")
	}
	e.noKeyInLogs(t)
}

// R19: nothing in cooldown (a real InCooldown revert is a wait and never counts), and nothing after the rule is off.
func TestSeam2_inCooldown_isAWait_andAfterRevoke_nothingIsSent(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))                  // under the trigger from the start
	for i := 0; i < 6 && len(e.receipts(t, b)) == 0; i++ { // a send is mined by the next block
		e.tick(t)
		e.market.Warp(e.ctx, 1)
	}
	if len(e.receipts(t, b)) != 1 {
		t.Fatalf("first protect missing; status %+v; log:\n%s", e.rig.Keeper.Status(b), e.rig.Logs.Text())
	}
	hf := e.hf(t, b)
	if hf.Cmp(fork.ArmedTarget) < 0 {
		t.Skipf("the first protect left the loan at %s, under the target: no full cooldown to test", hf)
	}
	nonce := e.nonce(t)
	e.fall(t, 1500) // under the trigger again, inside the 15 minute cooldown
	for range 6 {
		e.tick(t)
		e.market.Warp(e.ctx, 30)
	}
	st := e.rig.Keeper.Status(b)
	if e.nonce(t) != nonce || st.Failures != 0 || st.Kind != keeper.KindWaiting {
		t.Fatalf("nonce %d->%d status %+v: cooldown must be a wait, never a failure", nonce, e.nonce(t), st)
	}
	// Revoke: the rule goes inactive (a storage write stands in for the signed revoke); the keeper drops the loan.
	setRuleInactive(t, e, b)
	e.tick(t)
	if len(e.rig.Keeper.Watched()) != 0 || e.nonce(t) != nonce {
		t.Errorf("watched %v nonce %d: the keeper kept a loan whose rule is off", e.rig.Keeper.Watched(), e.nonce(t))
	}
}

func setRuleInactive(t *testing.T, e *env, b common.Address) {
	t.Helper()
	// The rules mapping sits at slot 21 (the same slot fork.ArmGuard writes); the active flag is the struct's fourth word.
	if err := fork.SetRuleActive(e.ctx, e.client, e.cfg, b, false); err != nil {
		t.Fatal(err)
	}
}

// Two loans under their trigger in one block: one protect in flight per keeper account, the lowest health factor first. The
// first cycle protects one loan; the second protects the other with the next nonce.
func TestSeam2_twoLoansCrossInOneBlock_bothAreProtected_oneAtATime_withTwoNonces(t *testing.T) {
	e := setup(t)
	a, b := e.staged(t, hfAbove), e.staged(t, hfAbove)
	e.tick(t)
	nonce0 := e.nonce(t)
	e.fall(t, 250) // both cross together
	e.tick(t)
	var done int
	for i := 0; i < 10; i++ { // the protect's block may land a moment after the send
		if done = len(e.receipts(t, a)) + len(e.receipts(t, b)); done > 0 {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	if done != 1 || e.nonce(t) != nonce0+1 {
		t.Fatalf("after the first cycle: %d loans protected, nonce %d -> %d; want exactly one at one nonce; keeper txs %s; log:\n%s", done, nonce0, e.nonce(t), e.keeperTxs(), e.rig.Logs.Text())
	}
	for i := 0; i < 6 && len(e.receipts(t, a))+len(e.receipts(t, b)) < 2; i++ {
		// A send is mined by the next block, so the cycle after it first reads the receipt and the one after that sends the
		// next protect.
		e.market.Warp(e.ctx, 1)
		e.tick(t)
	}
	if len(e.receipts(t, a)) != 1 || len(e.receipts(t, b)) != 1 {
		t.Fatalf("receipts a=%d b=%d after the second cycle; log:\n%s", len(e.receipts(t, a)), len(e.receipts(t, b)), e.rig.Logs.Text())
	}
	if got := e.nonce(t); got != nonce0+2 {
		t.Errorf("nonce %d -> %d, want two transactions with two nonces", nonce0, got)
	}
}

// R54: a keeper that restarts (new memory) finds the active rules from the guard's events, from the deploy block on.
func TestSeam2_restart_findsActiveRulesFromEvents(t *testing.T) {
	e := setup(t)
	a, b := e.staged(t, hfAbove), e.staged(t, hfAbove)
	fresh := keepertest.New(t, e.client, e.cfg)
	if err := fresh.Keeper.Tick(e.ctx); err != nil {
		t.Fatal(err)
	}
	got := map[common.Address]bool{}
	for _, w := range fresh.Keeper.Watched() {
		got[w] = true
	}
	if !got[a] || !got[b] {
		t.Fatalf("watched %v, want both armed loans (%s, %s)", fresh.Keeper.Watched(), a, b)
	}
}

// One batched read per block: three loans above the trigger cost one eth_call for health and rules, not one per loan.
func TestSeam2_oneBatchedCallPerBlock_forManyLoans(t *testing.T) {
	e := setup(t)
	e.staged(t, hfAbove)
	e.staged(t, hfAbove)
	e.staged(t, hfAbove)
	counter, proxied := countingProxy(t, e)
	rig := keepertest.NewWith(t, proxied, e.cfg)
	if err := rig.Keeper.Tick(e.ctx); err != nil { // the first cycle scans the events
		t.Fatal(err)
	}
	e.market.Warp(e.ctx, 2) // a new block
	counter.reset()
	if err := rig.Keeper.Tick(e.ctx); err != nil {
		t.Fatal(err)
	}
	if n := counter.calls("eth_call"); n != 1 {
		t.Fatalf("%d eth_call requests for 3+ watched loans in one cycle, want 1 (multicall)", n)
	}
}

// Jump wait: a sudden fall leaves the floor above the pool price. The keeper shows "Waiting for prices to settle", counts
// nothing for 120 s, and sends once the TWAP has caught up. A 3.5% jump is under what lifts the pool's fee to the band ceiling (a 5%
// jump already does: FeeAtCeiling(feePpm=29705) is refused first, by _effectiveBand in the guard's floor read, before the sale
// is tried), so the refusal is the floor and not the fee.
func TestSeam2_priceJump_waitsForPricesToSettle_thenSends(t *testing.T) {
	e := setup(t)
	e.deterministicTime(t) // a time-exact price move: chain time must not follow the wall clock
	b := e.staged(t, hfAbove)
	e.fall(t, 350) // one 3.5% step: HF about 1.129; the pool's fee stays under the 2.5% ceiling, so the refusal is the floor
	var waited bool
	start, _ := headTime(t, e)
	for i := 0; i < 30 && len(e.receipts(t, b)) == 0; i++ {
		e.tick(t)
		st := e.rig.Keeper.Status(b)
		now, _ := headTime(t, e)
		if st.Detail == "Waiting for prices to settle" {
			waited = true
		}
		if now-start <= 120 && st.Failures != 0 {
			t.Fatalf("status %+v after %d s: the wait counted as a failure", st, now-start)
		}
		e.market.Warp(e.ctx, 10)
	}
	if !waited {
		t.Fatalf("the keeper never showed the price wait; status %+v; log:\n%s", e.rig.Keeper.Status(b), e.rig.Logs.Text())
	}
	if len(e.receipts(t, b)) != 1 {
		t.Fatalf("no protect after the TWAP caught up; status %+v; log:\n%s", e.rig.Keeper.Status(b), e.rig.Logs.Text())
	}
}

// A 15% jump pushes the pool's charged fee above the 2.5% band ceiling: the guard refuses FeeAtCeiling. That is a fee spike,
// not the price wait: it is a market cause that counts toward N, and the keeper sends nothing until the fee falls back.
func TestSeam2_bigJump_feeAtCeiling_isCounted_notThePriceWait_thenSendsWhenTheFeeFalls(t *testing.T) {
	e := setup(t)
	e.deterministicTime(t) // a time-exact price move: chain time must not follow the wall clock
	b := e.staged(t, big.NewInt(1.30e18))
	e.fall(t, 1500)
	e.tick(t)
	st := e.rig.Keeper.Status(b)
	if !strings.Contains(st.Detail, "FeeAtCeiling") || st.Failures != 1 || len(e.receipts(t, b)) != 0 {
		t.Fatalf("status %+v, want one counted FeeAtCeiling failure and no send", st)
	}
	for i := 0; i < 60 && len(e.receipts(t, b)) == 0; i++ {
		e.market.Warp(e.ctx, 20)
		e.tick(t)
	}
	if len(e.receipts(t, b)) != 1 {
		t.Fatalf("no protect after the fee fell; status %+v; log:\n%s", e.rig.Keeper.Status(b), e.rig.Logs.Text())
	}
}

func headTime(t *testing.T, e *env) (uint64, error) {
	t.Helper()
	var h struct {
		Time hexutil.Uint64 `json:"timestamp"`
	}
	if err := e.client.CallContext(e.ctx, &h, "eth_getBlockByNumber", "latest", false); err != nil {
		t.Fatal(err)
	}
	return uint64(h.Time), nil
}

// Overnight basis: the pool sits 0.55% under the oracle (pools traded 30 to 55 bps under Chainlink overnight). The
// keeper still finds a size that sells, or says that none fits.
func TestSeam2_overnightBasis_poolHalfAPercentUnderTheOracle_keeperFindsASizeOrSaysNoneFits(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	oracle, _ := e.market.OraclePrice(e.ctx)
	pool := new(big.Int).Div(new(big.Int).Mul(oracle, big.NewInt(1e18)), e.usdc)
	pool.Mul(pool, big.NewInt(9945)).Div(pool, big.NewInt(10_000))
	if err := e.market.MovePool(e.ctx, pool); err != nil {
		t.Fatal(err)
	}
	e.market.Warp(e.ctx, 150) // the TWAP settles on the pool price
	e.tick(t)
	st := e.rig.Keeper.Status(b)
	if len(e.receipts(t, b)) == 1 {
		return
	}
	if st.Detail == "" {
		t.Fatalf("no protect and no reason; status %+v", st)
	}
	t.Logf("no size fits; the keeper says: %s", st.Detail)
}

// Guard on or off: the keeper reads the approvals and the allowance directly. Allowance 0 (set on Aave) is "stopped by user", no alert,
// no call; an approval removed is "needs you"; neither is a retry loop.
func TestSeam2_guardOff_allowanceZero_stoppedByUser_approvalRemoved_needsYou(t *testing.T) {
	e := setup(t)
	a := e.staged(t, big.NewInt(1.12e18))
	taker := takerOf(t, e)
	if err := fork.SendAs(e.ctx, e.client, a, taker, "approveWithdraw", e.cfg.Spoke, big.NewInt(nvdacReserve), e.cfg.Guard, new(big.Int)); err != nil {
		t.Fatal(err)
	}
	nonce := e.nonce(t)
	for range 3 {
		e.tick(t)
		e.market.Warp(e.ctx, 40)
	}
	if st := e.rig.Keeper.Status(a); st.Kind != keeper.KindStoppedByUser || e.nonce(t) != nonce {
		t.Fatalf("status %+v nonce %d->%d", st, nonce, e.nonce(t))
	}
	if !strings.Contains(e.rig.Logs.Text(), "guard off") {
		t.Error("the keeper did not log why it sends nothing")
	}
	// Another borrower removes the Giver approval on the spoke.
	b := e.staged(t, big.NewInt(1.12e18))
	giver := giverOf(t, e)
	if err := fork.SendAs(e.ctx, e.client, b, e.cfg.Spoke, "setUserPositionManager", giver, false); err != nil {
		t.Fatal(err)
	}
	e.tick(t)
	if st := e.rig.Keeper.Status(b); st.Kind != keeper.KindNeedsYou {
		t.Fatalf("status %+v, want needs you", st)
	}
	if len(e.receipts(t, b)) != 0 {
		t.Error("a protect was sent for a loan without a Giver approval")
	}
}

func takerOf(t *testing.T, e *env) common.Address { return guardAddr(t, e, "taker") }
func giverOf(t *testing.T, e *env) common.Address { return guardAddr(t, e, "giver") }
func guardAddr(t *testing.T, e *env, m string) common.Address {
	t.Helper()
	a, err := fork.GuardAddress(e.ctx, e.client, e.cfg, m)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// R20: N failures with a market cause give one stuck alert with the reason (here a feed older than 25 hours), and then
// back-off; a stub server on this machine receives the alerts.
func TestSeam2_oldFeed_stuckAlertWithReason_afterNFailures(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	if err := e.market.SetOracleKeepPrice(e.ctx, 26*3600); err != nil {
		t.Fatal(err)
	}
	hook := newHook(t)
	rig, err := keepertest.Build(e.ctx, e.kc(t), e.cfg, t.TempDir(), settingsNoBeat(), keeper.NewWebhookAlerter(hook.srv.URL, time.Second), nil)
	if err != nil {
		t.Fatal(err)
	}
	for range 5 {
		_ = rig.Keeper.Tick(e.ctx)
		e.market.Warp(e.ctx, 2)
	}
	alerts := hook.take()
	if len(alerts) != 1 || alerts[0]["kind"] != keeper.AlertProtectStuck || !strings.Contains(alerts[0]["text"], "FeedTooOld") || !strings.EqualFold(alerts[0]["borrower"], b.Hex()) {
		t.Fatalf("alerts %v; status %+v", alerts, rig.Keeper.Status(b))
	}
}

// R20: the keeper raises the down alert when it cannot reach the RPC, sends no heartbeat then, and a low balance alerts.
func TestSeam2_rpcDown_alert_noHeartbeat_andLowGasAlert(t *testing.T) {
	e := setup(t)
	hook, pings := newHook(t), newHook(t)
	_, proxied := countingProxy(t, e)
	set := settingsNoBeat()
	set.DownAfter = 2
	rig, err := keepertest.Build(e.ctx, proxied, e.cfg, t.TempDir(), set, keeper.NewWebhookAlerter(hook.srv.URL, time.Second), keeper.NewHTTPHeartbeat(pings.srv.URL+"/ping", time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if err := rig.Keeper.Tick(e.ctx); err != nil {
		t.Fatal(err)
	}
	if pings.count() != 1 {
		t.Fatalf("heartbeats %d after a healthy cycle", pings.count())
	}
	downProxy.Store(true)
	defer downProxy.Store(false)
	for range 3 {
		_ = rig.Keeper.Tick(e.ctx)
	}
	if pings.count() != 1 {
		t.Errorf("heartbeats %d: one was sent during the outage", pings.count())
	}
	kinds := ""
	for _, a := range hook.take() {
		kinds += a["kind"] + ","
	}
	if !strings.Contains(kinds, keeper.AlertRPCDown) {
		t.Errorf("alerts %q, want an RPC down alert", kinds)
	}
	downProxy.Store(false)
	e.client.CallContext(e.ctx, nil, "anvil_setBalance", rig.Address, hexutil.EncodeBig(big.NewInt(1e15)))
	e.market.Warp(e.ctx, 2)
	if err := rig.Keeper.Tick(e.ctx); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range hook.take() {
		found = found || a["kind"] == keeper.AlertLowGas
	}
	if !found {
		t.Error("no low-gas alert at a balance under the level")
	}
}

func settingsNoBeat() keeper.Settings {
	s := keeper.DefaultSettings()
	s.HeartbeatEvery = 0
	s.RuleOffLooks, s.RuleOffAfter = 1, 0 // a rule that reads off moves the loan to idle at the first look
	s.WaitBlocks, s.DropAfter = 10, 0     // see keepertest.NewWith: the scenarios mine a few blocks by hand
	return s
}

// ----- local stub servers: no outside call -----

type hook struct {
	srv *httptest.Server
	mu  sync.Mutex
	got []map[string]string
	n   int
}

func newHook(t *testing.T) *hook {
	h := &hook{}
	h.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		m := map[string]string{}
		_ = json.Unmarshal(b, &m)
		h.mu.Lock()
		h.got = append(h.got, m)
		h.n++
		h.mu.Unlock()
	}))
	t.Cleanup(h.srv.Close)
	return h
}
func (h *hook) take() []map[string]string {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := h.got
	h.got = nil
	return out
}
func (h *hook) count() int { h.mu.Lock(); defer h.mu.Unlock(); return h.n }

var downProxy atomic.Bool

type counts struct {
	mu sync.Mutex
	m  map[string]int
}

func (c *counts) reset()             { c.mu.Lock(); c.m = map[string]int{}; c.mu.Unlock() }
func (c *counts) calls(m string) int { c.mu.Lock(); defer c.mu.Unlock(); return c.m[m] }

// countingProxy puts a local reverse proxy in front of the fork that counts JSON-RPC methods and can be switched off.
func countingProxy(t *testing.T, e *env) (*counts, *rpc.Client) {
	t.Helper()
	forkRPC, err := forktest.ForkRPC()
	if err != nil {
		t.Fatal(err)
	}
	target, _ := url.Parse(forkRPC)
	c := &counts{m: map[string]int{}}
	rp := httputil.NewSingleHostReverseProxy(target)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if downProxy.Load() {
			w.WriteHeader(502)
			return
		}
		body, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		var one struct {
			Method string `json:"method"`
		}
		_ = json.Unmarshal(body, &one)
		c.mu.Lock()
		c.m[one.Method]++
		c.mu.Unlock()
		rp.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return c, client
}

var _ = context.Background

// An address with no rule is refused by the guard with RuleOff, and the keeper never sends for it.
func TestSeam2_noRule_theGuardRefusesWithRuleOff_andTheKeeperSendsNothing(t *testing.T) {
	e := setup(t)
	nobody := forktest.FreshAddress(t)
	res, err := e.rig.Chain.Simulate(e.ctx, nobody, false, big.NewInt(1e6))
	if err != nil || res.OK || res.Name != "RuleOff" {
		t.Fatalf("simulation %+v err %v, want the guard's RuleOff refusal", res, err)
	}
	nonce := e.nonce(t)
	e.tick(t)
	if e.nonce(t) != nonce {
		t.Error("the keeper sent a transaction with no loan to watch")
	}
}

// manualMining stops the fork's own blocks (the mine-on-send and the empty block every second), so a test decides when a
// block is mined. It starts both again when the test ends.
func (e *env) manualMining(t *testing.T) {
	t.Helper()
	for _, c := range []struct {
		method string
		arg    any
	}{{"evm_setAutomine", false}, {"evm_setIntervalMining", 0}} {
		if err := e.client.CallContext(e.ctx, nil, c.method, c.arg); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(e.restoreMining)
}

func (e *env) resumeMiningNow(t *testing.T) {
	t.Helper()
	e.resumeMining()
}

func (e *env) mine(t *testing.T) {
	t.Helper()
	if err := e.client.CallContext(e.ctx, nil, "evm_mine"); err != nil {
		t.Fatal(err)
	}
}

type poolTx struct {
	Hash   common.Hash    `json:"hash"`
	Nonce  hexutil.Uint64 `json:"nonce"`
	FeeCap *hexutil.Big   `json:"maxFeePerGas"`
	TipCap *hexutil.Big   `json:"maxPriorityFeePerGas"`
}

// poolDump is what the node says about its pool right now, raw, for a failure message.
func (e *env) poolDump() string {
	var content, status json.RawMessage
	_ = e.client.CallContext(e.ctx, &content, "txpool_content")
	_ = e.client.CallContext(e.ctx, &status, "txpool_status")
	return fmt.Sprintf("txpool_status=%s txpool_content=%s keeper=%s", status, content, e.rig.Address.Hex())
}

// pending lists the keeper account's transactions in the node's pool.
func (e *env) pending(t *testing.T) []poolTx {
	t.Helper()
	var content struct {
		Pending map[string]map[string]poolTx `json:"pending"`
	}
	if err := e.client.CallContext(e.ctx, &content, "txpool_content"); err != nil {
		t.Fatal(err)
	}
	var out []poolTx
	for from, byNonce := range content.Pending {
		if strings.EqualFold(from, e.rig.Address.Hex()) {
			for _, tx := range byNonce {
				out = append(out, tx)
			}
		}
	}
	return out
}

// mineHeld mines one block with the block gas limit set under the keeper's transaction, then restores the limit: the block
// is mined without the transaction, which stays in the pool (a transaction that does not fit a block is skipped, not
// evicted). The limit is back to normal before the keeper reads or simulates anything, because an eth_call is held to the
// block gas limit too.
func (e *env) mineHeld(t *testing.T, limit uint64) {
	t.Helper()
	restore := e.holdByGasLimit(t, limit)
	e.mine(t)
	restore()
}

// heldBlockGasLimit is under the keeper's transaction (its gas limit is the estimate, about 1.39 million, plus 20%) and above
// what a simulation or an estimate of the same call needs, so the keeper can still read and simulate while the block is mined.
const heldBlockGasLimit = 1_500_000

// holdByGasLimit lowers the block gas limit and returns a function that puts it back to the limit the fork had when the test
// began (e.gasLimit, read once in setup). It must not read the latest block's limit: a block mined under the low limit
// carries the low limit, and "restoring" that would leave the fork stuck with it.
func (e *env) holdByGasLimit(t *testing.T, limit uint64) func() {
	t.Helper()
	set := func(v uint64) {
		if err := e.client.CallContext(e.ctx, nil, "evm_setBlockGasLimit", v); err != nil {
			t.Fatalf("evm_setBlockGasLimit: %v", err)
		}
	}
	set(limit)
	t.Cleanup(func() { _ = e.client.CallContext(context.Background(), nil, "evm_setBlockGasLimit", e.gasLimit) })
	return func() { set(e.gasLimit) }
}

// keeperTxs describes the keeper's mined transactions in the last blocks: block, gas limit, status, gas used. For failure messages.
func (e *env) keeperTxs() string {
	var head hexutil.Uint64
	_ = e.client.CallContext(e.ctx, &head, "eth_blockNumber")
	out := ""
	for n := uint64(head); n+20 > uint64(head) && n > 0; n-- {
		var blk struct {
			Transactions []struct {
				Hash common.Hash    `json:"hash"`
				From common.Address `json:"from"`
				Gas  hexutil.Uint64 `json:"gas"`
			} `json:"transactions"`
		}
		_ = e.client.CallContext(e.ctx, &blk, "eth_getBlockByNumber", hexutil.EncodeUint64(n), true)
		for _, tx := range blk.Transactions {
			if tx.From == e.rig.Address {
				var r struct {
					Status  string `json:"status"`
					GasUsed string `json:"gasUsed"`
				}
				_ = e.client.CallContext(e.ctx, &r, "eth_getTransactionReceipt", tx.Hash)
				out += fmt.Sprintf("[block %d gas limit %d status %s gasUsed %s] ", n, uint64(tx.Gas), r.Status, r.GasUsed)
			}
		}
	}
	return out
}

// A send that is held (no block has room for it): the keeper keeps exactly one live transaction, never one more at a higher
// nonce; after the wait it replaces the SAME nonce with higher fees; once blocks have room again, the replacement mines and
// one protect lands. All at the default cost cap.
func TestSeam2_heldSend_isReplacedAtTheSameNonce_neverSentAgain(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	nonce0 := e.nonce(t)
	e.manualMining(t)
	e.tick(t) // sends, and the transaction waits in the pool
	first := e.pending(t)
	if len(first) != 1 || uint64(first[0].Nonce) != nonce0 {
		t.Fatalf("pool %+v, want one keeper transaction at nonce %d; raw: %s; keeper log:\n%s", first, nonce0, e.poolDump(), e.rig.Logs.Text())
	}
	for range 11 {
		e.mineHeld(t, heldBlockGasLimit) // under the transaction's gas: the block is mined without it
		e.tick(t)
		if p := e.pending(t); len(p) != 1 || uint64(p[0].Nonce) != nonce0 {
			t.Fatalf("pool %+v during the hold: want one live transaction at nonce %d; raw: %s; nonce now %d; keeper log:\n%s", p, nonce0, e.poolDump(), e.nonce(t), e.rig.Logs.Text())
		}
	}
	if len(e.receipts(t, b)) != 0 {
		t.Fatalf("the held transaction mined; log:\n%s", e.rig.Logs.Text())
	}
	repl := e.pending(t)
	if len(repl) != 1 || repl[0].Hash == first[0].Hash || uint64(repl[0].Nonce) != nonce0 ||
		repl[0].FeeCap.ToInt().Cmp(first[0].FeeCap.ToInt()) <= 0 || repl[0].TipCap.ToInt().Cmp(first[0].TipCap.ToInt()) <= 0 {
		t.Fatalf("pool %+v after the wait, first %+v: want the same nonce with both fees higher; keeper log:\n%s", repl, first, e.rig.Logs.Text())
	}
	e.mine(t) // a block with room: the replacement mines
	e.tick(t)
	if len(e.receipts(t, b)) != 1 || e.nonce(t) != nonce0+1 {
		t.Fatalf("receipts %d nonce %d -> %d; keeper txs %s; log:\n%s", len(e.receipts(t, b)), nonce0, e.nonce(t), e.keeperTxs(), e.rig.Logs.Text())
	}
	e.noKeyInLogs(t)
	e.reportCost(t, b)
}

// A node drops a pending protect whose fee cap falls under the base fee (Anvil does it when a block is mined above it). No
// receipt, not in the pool, the nonce unmoved: the keeper sees it, does not wait for ever, and resends at the SAME nonce under
// the cost cap. While the base fee is above what the cap allows it refuses with the reason and alerts once; when the base fee
// is back, the resend goes through and the protect lands.
func TestSeam2_aDroppedSend_isResentAtTheSameNonce_underTheCostCap(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	nonce0 := e.nonce(t)
	hook := newHook(t)
	set := settingsNoBeat()
	rig, err := keepertest.Build(e.ctx, e.kc(t), e.cfg, t.TempDir(), set, keeper.NewWebhookAlerter(hook.srv.URL, 5*time.Second), nil)
	if err != nil {
		t.Fatal(err)
	}
	e.rig = rig
	e.manualMining(t)
	e.tick(t)
	if p := e.pending(t); len(p) != 1 {
		t.Fatalf("pool %+v, want the keeper's transaction; raw: %s", p, e.poolDump())
	}
	// A block mined at a base fee far above the transaction's fee cap: the node drops the transaction.
	if err := e.client.CallContext(e.ctx, nil, "anvil_setNextBlockBaseFeePerGas", hexutil.EncodeBig(big.NewInt(5e9))); err != nil {
		t.Fatal(err)
	}
	e.mine(t)
	if p := e.pending(t); len(p) != 0 || e.nonce(t) != nonce0 {
		t.Fatalf("pool %+v nonce %d: the node should have dropped the transaction", p, e.nonce(t))
	}
	for range 3 {
		e.tick(t)
		e.mine(t)
	}
	// The base fee is far above what the cap allows: refused with the reason, one alert, nothing sent.
	if p := e.pending(t); len(p) != 0 {
		t.Fatalf("pool %+v: a resend went out above the cap; log:\n%s", p, rig.Logs.Text())
	}
	alerts := hook.take()
	if len(alerts) != 1 || !strings.Contains(alerts[0]["text"], "cost cap is below the base fee") {
		t.Fatalf("alerts %v; log:\n%s", alerts, rig.Logs.Text())
	}
	// The base fee is back down: the next resend goes through at the same nonce, and it mines.
	if err := e.client.CallContext(e.ctx, nil, "anvil_setNextBlockBaseFeePerGas", hexutil.EncodeBig(big.NewInt(1_000))); err != nil {
		t.Fatal(err)
	}
	e.mine(t)
	for i := 0; i < 8; i++ {
		e.tick(t)
		if len(e.pending(t)) > 0 { // the resend is in the pool: stop before a block mines it
			break
		}
		e.mine(t)
	}
	p := e.pending(t)
	if len(p) != 1 || uint64(p[0].Nonce) != nonce0 {
		t.Fatalf("pool %+v, want one resend at nonce %d; log:\n%s", p, nonce0, rig.Logs.Text())
	}
	e.resumeMiningNow(t)
	e.mine(t)
	e.tick(t)
	if len(e.receipts(t, b)) != 1 || e.nonce(t) != nonce0+1 {
		t.Fatalf("receipts %d nonce %d -> %d; keeper txs %s; log:\n%s", len(e.receipts(t, b)), nonce0, e.nonce(t), e.keeperTxs(), rig.Logs.Text())
	}
}

// reportCost measures the mined protect: gas used, the fee paid, Base's L1 data fee (from the gas price oracle, as in
// FORK_FACTS), and the ETH/USD price from the Chainlink feed on the fork. The default cost cap must leave room for it.
func (e *env) reportCost(t *testing.T, b common.Address) {
	t.Helper()
	rs := e.receipts(t, b)
	if len(rs) == 0 {
		return
	}
	var rc struct {
		GasUsed   hexutil.Uint64 `json:"gasUsed"`
		Effective *hexutil.Big   `json:"effectiveGasPrice"`
	}
	if err := e.client.CallContext(e.ctx, &rc, "eth_getTransactionReceipt", rs[0].TxHash); err != nil {
		t.Fatal(err)
	}
	tx, _, err := e.eth.TransactionByHash(e.ctx, rs[0].TxHash)
	if err != nil {
		t.Fatal(err)
	}
	oracleABI, _ := abi.JSON(strings.NewReader(`[{"type":"function","name":"getL1Fee","stateMutability":"view","inputs":[{"name":"_data","type":"bytes"}],"outputs":[{"name":"","type":"uint256"}]}]`))
	in, _ := oracleABI.Pack("getL1Fee", tx.Data())
	gpo := common.HexToAddress("0x420000000000000000000000000000000000000F")
	out, err := e.eth.CallContract(e.ctx, ethereum.CallMsg{To: &gpo, Data: in}, nil)
	l1 := new(big.Int)
	if err == nil {
		l1.SetBytes(out)
	}
	feedABI, _ := abi.JSON(strings.NewReader(`[{"type":"function","name":"latestRoundData","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint80"},{"name":"","type":"int256"},{"name":"","type":"uint256"},{"name":"","type":"uint256"},{"name":"","type":"uint80"}]}]`))
	fin, _ := feedABI.Pack("latestRoundData")
	feed := common.HexToAddress("0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70")
	fout, ferr := e.eth.CallContract(e.ctx, ethereum.CallMsg{To: &feed, Data: fin}, nil)
	ethUSD := 0.0
	if ferr == nil {
		if v, err := feedABI.Unpack("latestRoundData", fout); err == nil {
			f, _ := new(big.Float).Quo(new(big.Float).SetInt(v[1].(*big.Int)), big.NewFloat(1e8)).Float64()
			ethUSD = f
		}
	}
	gasWei := new(big.Int).Mul(new(big.Int).SetUint64(uint64(rc.GasUsed)), rc.Effective.ToInt())
	t.Logf("COST: gasUsed %d, effectiveGasPrice %s wei, gas fee %s wei, L1 data fee %s wei, ETH/USD %.2f", uint64(rc.GasUsed), rc.Effective.ToInt(), gasWei, l1, ethUSD)
	// What the protect costs at Base's own fee (FORK_FACTS method): gas used x the block's base fee, plus the L1 data fee.
	var hdr struct {
		BaseFee *hexutil.Big `json:"baseFeePerGas"`
	}
	if err := e.client.CallContext(e.ctx, &hdr, "eth_getBlockByNumber", hexutil.EncodeUint64(rs[0].BlockNumber), false); err != nil {
		t.Fatal(err)
	}
	atBase := new(big.Int).Mul(new(big.Int).SetUint64(uint64(rc.GasUsed)), hdr.BaseFee.ToInt())
	atBase.Add(atBase, l1)
	usd := ethUSD * float64(new(big.Int).Div(atBase, big.NewInt(1e9)).Int64()) / 1e9
	t.Logf("COST: at the block's base fee %s wei the protect costs %s wei with the L1 fee (about $%.4f); the default cap is %s wei (about $%.2f); Anvil's own tip made the real fee %s wei", hdr.BaseFee.ToInt(), atBase, usd, keeper.DefaultMaxCostWei, ethUSD*0.0003, gasWei)
	if atBase.Cmp(keeper.DefaultMaxCostWei) > 0 {
		t.Errorf("a protect at Base's fee costs %s wei, over the default cost cap %s", atBase, keeper.DefaultMaxCostWei)
	}
}

// Restart with a transaction left pending by an earlier process: the new keeper cancels that nonce with a higher fee, waits
// for it to mine, and only then sends its own protect, at the next nonce.
func TestSeam2_restartWithAPendingTransaction_cancelsTheGap_thenProtects(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	nonce0 := e.nonce(t)
	e.manualMining(t)
	e.tick(t) // the first process sends a protect that stays pending
	// A new process with the same key: a new keeper on the same account.
	again, err := keepertest.Reuse(e.ctx, e.kc(t), e.cfg, e.rig)
	if err != nil {
		t.Fatal(err)
	}
	if err := again.Keeper.Tick(e.ctx); err != nil {
		t.Fatal(err)
	}
	p := e.pending(t)
	if len(p) != 1 || uint64(p[0].Nonce) != nonce0 || len(e.receipts(t, b)) != 0 {
		t.Fatalf("pool %+v: want the cancel replacing the pending transaction at nonce %d; log:\n%s", p, nonce0, again.Logs.Text())
	}
	e.resumeMiningNow(t)
	e.mine(t)
	for range 3 {
		if err := again.Keeper.Tick(e.ctx); err != nil {
			t.Fatal(err)
		}
		e.mine(t)
	}
	rs := e.receipts(t, b)
	if len(rs) != 1 || e.nonce(t) != nonce0+2 {
		t.Fatalf("receipts %d nonce %d -> %d, want the cancel at %d and one protect at %d; log:\n%s", len(rs), nonce0, e.nonce(t), nonce0, nonce0+1, again.Logs.Text())
	}
}

// staleBudget makes the keeper's budget read show no cooldown, so the pre-check passes and the guard's own refusal comes
// from the preview and the simulation.
type staleBudget struct{ keeper.Chain }

func (s staleBudget) Borrower(ctx context.Context, b common.Address) (keeper.BorrowerRead, error) {
	r, err := s.Chain.Borrower(ctx, b)
	r.Budget = keeper.Budget{}
	r.BudgetLeft = new(big.Int).Mul(big.NewInt(1000), big.NewInt(1e6))
	return r, err
}

// The real InCooldown revert, decoded from the guard's own error data, goes through the keeper: a wait, never a failure.
func TestSeam2_realInCooldownRevert_throughTheKeeper_isAWaitNeverAFailure(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	for i := 0; i < 6 && len(e.receipts(t, b)) == 0; i++ { // a send is mined by the next block
		e.tick(t)
		e.market.Warp(e.ctx, 1)
	}
	if len(e.receipts(t, b)) != 1 || e.hf(t, b).Cmp(fork.ArmedTarget) < 0 {
		t.Skipf("the first protect did not reach the target, so no full cooldown (health factor %s, target %s)", e.hf(t, b), fork.ArmedTarget)
	}
	e.fall(t, 1500)
	set := keeper.DefaultSettings()
	set.HeartbeatEvery = 0
	set.WaitBlocks, set.DropAfter = 10, 0
	set.RuleOffLooks, set.RuleOffAfter = 1, 0
	logs := &keepertest.Log{}
	k := keeper.New(staleBudget{e.rig.Chain}, set, nil, nil, logs.Printf)
	nonce := e.nonce(t)
	for range 3 {
		if err := k.Tick(e.ctx); err != nil {
			t.Fatal(err)
		}
		e.market.Warp(e.ctx, 2)
	}
	st := k.Status(b)
	if st.Kind != keeper.KindWaiting || st.Failures != 0 || e.nonce(t) != nonce {
		t.Fatalf("status %+v nonce %d->%d; log:\n%s", st, nonce, e.nonce(t), logs.Text())
	}
	res, err := e.rig.Chain.Simulate(e.ctx, b, false, big.NewInt(5e6))
	if err != nil || res.Name != "InCooldown" {
		t.Errorf("simulation %+v err %v, want the guard's InCooldown revert", res, err)
	}
}

// Cycle time on a warm fork: 20 cycles with one watched loan, 20 with two (both above their trigger: one batched read each),
// and 20 of the heavy per-loan path (a loan whose guard is off, re-read on every cycle: about 25 requests). The median and the
// maximum go in the report. It never fails on time (fork timing depends on the machine and on a cold or warm fork); the 5 s
// rule for folding the reads into one call is a decision on the reported numbers. It runs only with TUTELA_MEASURE_CYCLE=1.
func TestSeam2_cycleTime_warmFork_normalAndPerLoan(t *testing.T) {
	if os.Getenv("TUTELA_MEASURE_CYCLE") != "1" {
		t.Skip("a measurement, not a check: set TUTELA_MEASURE_CYCLE=1 to run it")
	}
	e := setup(t)
	a, b := e.staged(t, hfAbove), e.staged(t, hfAbove)
	set := settingsNoBeat()
	set.Recheck = 0 // re-read a needs-you loan on every cycle
	rig, err := keepertest.Build(e.ctx, e.kc(t), e.cfg, t.TempDir(), set, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	measure := func(label string, k *keeper.Keeper) (median, max time.Duration) {
		t.Helper()
		var d []time.Duration
		for range 21 { // the first cycle warms the fork and is not counted
			if err := e.market.Warp(e.ctx, 1); err != nil {
				t.Fatal(err)
			}
			start := time.Now()
			if err := k.Tick(e.ctx); err != nil {
				t.Fatal(err)
			}
			d = append(d, time.Since(start))
		}
		d = d[1:]
		sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
		t.Logf("CYCLE %s: median %s, max %s over 20 cycles", label, d[len(d)/2], d[len(d)-1])
		return d[len(d)/2], d[len(d)-1]
	}
	// Two loans watched by the first keeper; take one out of its view to measure one loan.
	if err := fork.SetRuleActive(e.ctx, e.client, e.cfg, b, false); err != nil {
		t.Fatal(err)
	}
	oneMedian, _ := measure("one loan above its trigger", rig.Keeper)
	if err := fork.SetRuleActive(e.ctx, e.client, e.cfg, b, true); err != nil {
		t.Fatal(err)
	}
	two, err := keepertest.Build(e.ctx, e.kc(t), e.cfg, t.TempDir(), set, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	twoMedian, _ := measure("two loans above their trigger", two.Keeper)
	// The heavy path: a loan under its trigger whose Taker allowance is 0 (the guard is off): the keeper re-reads it fully.
	c := e.staged(t, big.NewInt(1.12e18))
	if err := fork.SendAs(e.ctx, e.client, c, takerOf(t, e), "approveWithdraw", e.cfg.Spoke, big.NewInt(nvdacReserve), e.cfg.Guard, new(big.Int)); err != nil {
		t.Fatal(err)
	}
	heavy, err := keepertest.Build(e.ctx, e.kc(t), e.cfg, t.TempDir(), set, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	measure("per-loan reads (a loan under its trigger, guard off, re-read each cycle)", heavy.Keeper)
	_ = a
	_, _ = oneMedian, twoMedian
}

// The cut search's cost on a fork: the time of one Preview and one Simulate (eth_call), and the tries and the slice of the
// keeper's own search when the pool sits 1% under the oracle. Run with a fork on your own port; the numbers go to FORK_FACTS.md.
func TestSeam2_cutSearch_timeOfOneEthCall_andTriesUnderAOnePercentPush(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.12e18))
	oracle, _ := e.market.OraclePrice(e.ctx)
	pool := new(big.Int).Div(new(big.Int).Mul(oracle, big.NewInt(1e18)), e.usdc)
	pool.Mul(pool, big.NewInt(9900)).Div(pool, big.NewInt(10_000))
	if err := e.market.MovePool(e.ctx, pool); err != nil {
		t.Fatal(err)
	}
	e.market.Warp(e.ctx, 150)
	br, err := e.rig.Chain.Borrower(e.ctx, b)
	if err != nil {
		t.Fatal(err)
	}
	var worst time.Duration
	var total time.Duration
	const n = 10
	for range n {
		t0 := time.Now()
		if _, _, err := e.rig.Chain.Preview(e.ctx, b, false, br.BudgetLeft); err != nil {
			t.Fatal(err)
		}
		if _, err := e.rig.Chain.Simulate(e.ctx, b, false, br.BudgetLeft); err != nil {
			t.Fatal(err)
		}
		d := time.Since(t0)
		total += d
		if d > worst {
			worst = d
		}
	}
	t.Logf("preview + simulate: mean %v, worst %v over %d pairs; bound %d tries", total/n, worst, n, keeper.MaxSizeTries)
	e.tick(t)
	for _, line := range strings.Split(e.rig.Logs.Text(), "\n") {
		if strings.Contains(line, "largest passing size") {
			t.Log(line)
		}
	}
}
