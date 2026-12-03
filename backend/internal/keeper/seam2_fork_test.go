package keeper_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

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
	b := e.staged(t, big.NewInt(1.12e18)) // under the trigger from the start
	e.tick(t)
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

// R54: two loans under their trigger in one block are both protected with two nonces, and one batched read covers both.
func TestSeam2_twoLoansCrossInOneBlock_bothAreProtected_withTwoNonces(t *testing.T) {
	e := setup(t)
	a, b := e.staged(t, hfAbove), e.staged(t, hfAbove)
	e.tick(t)
	nonce0 := e.nonce(t)
	e.fall(t, 250) // both cross together
	e.tick(t)
	if len(e.receipts(t, a)) != 1 || len(e.receipts(t, b)) != 1 {
		t.Fatalf("receipts a=%d b=%d; log:\n%s", len(e.receipts(t, a)), len(e.receipts(t, b)), e.rig.Logs.Text())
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
	rig := keepertest.New(t, proxied, e.cfg)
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
// nothing for 120 s, and sends once the TWAP has caught up. A 5% jump keeps the pool's fee under the band ceiling, so the
// refusal is the floor and not the fee.
func TestSeam2_priceJump_waitsForPricesToSettle_thenSends(t *testing.T) {
	e := setup(t)
	b := e.staged(t, big.NewInt(1.20e18))
	e.fall(t, 500) // one 5% step: HF about 1.14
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
	rig, err := keepertest.Build(e.ctx, e.client, e.cfg, t.TempDir(), settingsNoBeat(), keeper.NewWebhookAlerter(hook.srv.URL, time.Second), nil)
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
