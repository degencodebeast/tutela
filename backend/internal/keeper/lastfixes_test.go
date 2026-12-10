package keeper

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
)

// M1: an outage that starts within 10 minutes of an earlier one still alerts when it lasts; the flag is set only when an alert went out.
func TestLogsDownAlert_afterASuppressedOne_goesOutWhenTheOutageLasts(t *testing.T) {
	r := newRig(t)
	clock := time.Unix(13_000_000, 0)
	r.k.now = func() time.Time { return clock }
	r.tick(2)
	step := func(d time.Duration, n int) {
		for range n {
			clock = clock.Add(d)
			r.f.block(2)
			_ = r.k.Tick(context.Background())
		}
	}
	r.f.ruleErr = errDown
	step(10*time.Second, 12) // 2 minutes: the first alert
	r.f.ruleErr = nil
	step(31*time.Second, 2)
	r.f.ruleErr = errDown
	step(10*time.Second, 12) // 2 minutes in the next outage, inside the 10-minute limit: suppressed
	step(30*time.Second, 60) // 30 minutes more
	if n := countAlerts(r, AlertLogsDown); n != 2 {
		t.Errorf("%d logs-down alerts in a 30 minute outage after an earlier one, want 2", n)
	}
}

type nodeDownChain struct{ *fakeChain }

func (nodeDownChain) LogNodesDown(time.Duration) bool { return true }

// M1: the log node alert and the rule-log alert have their own limits.
func TestLogNodeAlert_andScanAlert_haveTheirOwnKinds(t *testing.T) {
	f := newFake()
	set := DefaultSettings()
	set.HeartbeatEvery, set.ScanEvery, set.IdleEvery = 0, 0, 0
	al := &recAlerts{}
	clock := time.Unix(14_000_000, 0)
	k := New(nodeDownChain{f}, set, al, nil, nil)
	k.now = func() time.Time { return clock }
	f.block(1)
	_ = k.Tick(context.Background())
	f.ruleErr = errDown
	for range 8 {
		clock = clock.Add(30 * time.Second)
		f.block(1)
		_ = k.Tick(context.Background())
	}
	kinds := map[string]int{}
	for _, a := range al.got {
		kinds[a.Kind]++
	}
	if kinds[AlertLogNodeDown] != 1 || kinds[AlertLogsDown] != 1 {
		t.Errorf("alerts %v: the log node alert and the rule-log alert must each go out once", kinds)
	}
}

type idleFail struct {
	*fakeChain
	bad common.Address
}

func (c idleFail) Loans(ctx context.Context, bs []common.Address) ([]LoanRead, error) {
	if len(bs) == 1 && bs[0] == c.bad {
		return nil, errDown
	}
	return c.fakeChain.Loans(ctx, bs)
}

// M2: a cycle that did not read the idle loans does not end the idle failure episode.
func TestIdleFailure_isNotClearedByACycleThatReadNothing(t *testing.T) {
	f := newFake()
	watched, idle := addr(1), addr(2)
	f.under(watched)
	hi := f.loans[watched]
	hi.HealthFactor = hi.Trigger
	f.loans[watched] = hi
	f.events[12] = []RuleEvent{{Borrower: idle}}
	f.loans[idle] = LoanRead{Borrower: idle, ReadOK: true}
	set := DefaultSettings()
	set.HeartbeatEvery, set.ScanEvery, set.IdleEvery = 0, 0, 5*time.Second
	al := &recAlerts{}
	clock := time.Unix(15_000_000, 0)
	k := New(idleFail{f, idle}, set, al, nil, nil)
	k.now = func() time.Time { return clock }
	for range 150 {
		clock = clock.Add(time.Second)
		f.block(1)
		if err := k.Tick(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if n := countAlerts(&rig{alerts: al}, AlertIdleDown); n != 1 {
		t.Errorf("%d idle-read-down alerts after 150 s of failing idle reads, want 1", n)
	}
}

// A hung log node must not use the whole startup check: the next node's chain is still checked.
func TestStartupCheck_aHungFirstNode_doesNotHideTheSecondNodesWrongChain(t *testing.T) {
	chain, _, n1, n2 := twoLogNodes(t)
	chain.checkTimeout = 600 * time.Millisecond
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	n1.on("eth_chainId", func([]json.RawMessage) any { <-release; return "0x2105" })
	n2.value("eth_chainId", "0x1")
	var logs []string
	chain.CheckLogRange(context.Background(), 1000, func(f string, a ...any) { logs = append(logs, sprintf(f, a...)) })
	if !strings.Contains(strings.Join(logs, "\n"), "log 2 node is on another chain") {
		t.Errorf("logs %v: the second node's wrong chain was not found", logs)
	}
}
