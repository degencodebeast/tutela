package keeper

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"github.com/ethereum/go-ethereum/common"
)

// inflight is the one protect the keeper account has on the network. While it has no receipt the keeper sends nothing
// with a higher nonce, for this loan or any other. A transaction that stays unmined is replaced at the SAME nonce with
// higher fees, or cancelled, and never sent again beside the first.
type inflight struct {
	plan      *sendPlan
	sent      Sent
	hashes    []sentHash // every transaction sent at this nonce: any of them may be the one that mines
	sentBlock uint64     // the block of the last send or replacement
	bumps     int
	cancel    bool // the live transaction is a cancel, not a protect
	alerted   bool
	since     uint64 // block time of the first send
	long      bool   // in flight for 90 s of block time without a result: no heartbeat, one alert
	longSent  bool
	clear     clearLook
	missing   int // consecutive looks in which no node knew any of the hashes
	// missingSince is the block time of the first of those looks; lost keeps a drop that a failed recheck could not act on.
	missingSince uint64
	lost         bool
}

// clearLook counts the looks in which a stuck transaction's nonce was clean: used on chain, and every hash cleanly not found.
type clearLook struct {
	looks int
	since uint64
}

type sentHash struct {
	hash   common.Hash
	cancel bool
}

// recovering is a transaction sent at a restart to clear a pending nonce that this process did not send.
type recovering struct {
	sent      Sent
	hashes    []common.Hash
	sentBlock uint64
	attempts  int
	alerted   bool
	since     uint64
	long      bool
	longSent  bool
	clear     clearLook
}

// busy says whether the keeper must send no protect: one is in flight, a restart cancel is clearing a nonce, or restart recovery
// has not succeeded yet (a pending nonce may exist and nothing is known about it).
func (k *Keeper) busy() bool { return k.inflight != nil || len(k.recovery) > 0 || !k.recovered }

// sendFirst sends the plan of the loan with the lowest health factor and tracks it. Other loans wait behind it: one
// protect is in flight per keeper account.
func (k *Keeper) sendFirst(ctx context.Context, head Head, plans []*sendPlan) {
	if len(plans) == 0 {
		return
	}
	sort.SliceStable(plans, func(i, j int) bool { return plans[i].hf.Cmp(plans[j].hf) < 0 })
	first := plans[0]
	for _, p := range plans[1:] {
		k.logf("loan %s: waits behind loan %s (one protect in flight per keeper account)", p.borrower.Hex(), first.borrower.Hex())
		k.decisions[p.borrower] = fmt.Sprintf("protect ready, waits behind loan %s (one protect in flight per keeper account)", first.borrower.Hex())
	}
	sent, err := k.chain.Send(ctx, first.borrower, first.zeroTip, first.maxRepay)
	var unconfirmed *UnconfirmedSend
	if errors.As(err, &unconfirmed) && sent.Hash != (common.Hash{}) {
		// The answer did not come back; the node may hold the transaction. Track it at its nonce: no new protect goes out above
		// it. The normal path then decides: the node knows it (wait, replace, cancel) or it does not (resend at the SAME nonce).
		k.logf("loan %s: the send of nonce %d was not confirmed (%v); tracking it and sending nothing above it", first.borrower.Hex(), sent.Nonce, unconfirmed.Err)
		err = nil
	}
	if err != nil {
		k.logf("loan %s: send refused, trying again next block: %v", first.borrower.Hex(), err)
		k.sendFailed(ctx, head, first.borrower)
		if (errors.Is(err, ErrCostCap) || errors.Is(err, ErrL1FeeUnreadable)) && !k.capAlerted {
			// One alert for the whole episode, not one per block; it clears when a send goes through.
			k.capAlerted = true
			k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: first.borrower, Text: fmt.Sprintf("Protect cannot be sent for %s: %v. The keeper tries again each block.", first.borrower.Hex(), err)})
		}
		return
	}
	k.capAlerted = false
	k.sendOK(first.borrower)
	k.inflight = &inflight{plan: first, sent: sent, hashes: []sentHash{{hash: sent.Hash}}, sentBlock: head.Number, since: max(head.Time, 1)}
	k.decisions[first.borrower] = fmt.Sprintf("protect sent (nonce %d)%s", sent.Nonce, first.restNote())
	s := k.st(first.borrower)
	s.status = Status{Kind: KindWaiting, Detail: "protect sent, waiting for the receipt", Failures: s.status.Failures}
	k.logf("loan %s: protect sent (nonce %d, %s)%s", first.borrower.Hex(), sent.Nonce, describe(sent), first.restNote())
	k.advance(ctx, head) // the receipt may already be there
}

// sendFailed notes a send of a ready protect that was refused. A run of them for a minute of block time ends the heartbeat and sends one
// alert (a cost cap alert may have gone out earlier).
func (k *Keeper) sendFailed(ctx context.Context, head Head, b common.Address) {
	s := k.st(b)
	if s.sendSince == 0 {
		s.sendSince = max(head.Time, 1)
	}
	if head.Time >= s.sendSince+60 {
		k.unhealthy[b] = true
		if !s.sendAlerted {
			s.sendAlerted = k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("The keeper has not been able to send the protect for %s for a minute. This loan may be unprotected. It keeps trying.", b.Hex())})
		}
	}
}

func (k *Keeper) sendOK(b common.Address) {
	if s, ok := k.state[b]; ok {
		s.sendSince, s.sendAlerted = 0, false
	}
	delete(k.unhealthy, b)
}

// advance moves the in-flight work one step: one receipt read for each pending transaction, and, once a transaction has
// waited WaitBlocks without a receipt, one replacement or cancel. It never waits.
func (k *Keeper) advance(ctx context.Context, head Head) {
	if in := k.inflight; in != nil && !k.watchInflight(ctx, head, in) {
		for _, h := range in.hashes {
			r, err := k.chain.Receipt(ctx, h.hash)
			if err != nil {
				k.logf("loan %s: cannot read the receipt: %v", in.plan.borrower.Hex(), err)
				k.advanceRecovery(ctx, head)
				return
			}
			if r != nil {
				k.finish(ctx, head, in, h, r)
				k.advanceRecovery(ctx, head)
				return
			}
		}
		if k.dropped(ctx, head, in) {
			k.resendDropped(ctx, head, in)
		} else if head.Number >= in.sentBlock && head.Number-in.sentBlock >= k.set.WaitBlocks {
			k.act(ctx, head, in)
		}
	}
	k.advanceRecovery(ctx, head)
}

// stuckAfter is the block time a transaction may be in flight without a result before it is loud.
const stuckAfter = 90

// watchInflight is the first step of every cycle that has a transaction in flight, whatever the later steps do: after 90 s of block time without a
// result it sends one alert and the heartbeat stops (every other loan waits behind it). It also clears the transaction when its nonce is
// provably used (see tryClear). It reports whether the transaction was cleared.
func (k *Keeper) watchInflight(ctx context.Context, head Head, in *inflight) bool {
	if head.Time < in.since+stuckAfter {
		return false
	}
	in.long = true
	if !in.longSent && !in.alerted { // the alert of the last bump or the cost cap already said it
		b := in.plan.borrower
		in.longSent = k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("The protect for %s has had no result for %d s (nonce %d). The keeper sends nothing above it, so every loan waits behind it.", b.Hex(), stuckAfter, in.sent.Nonce)})
	}
	hashes := make([]common.Hash, 0, len(in.hashes))
	for _, h := range in.hashes {
		hashes = append(hashes, h.hash)
	}
	if !k.tryClear(ctx, in.sent.Nonce, hashes, &in.clear) {
		return false
	}
	b := in.plan.borrower
	k.logf("loan %s: nonce %d is used on chain and none of our transactions at it is known; the keeper goes on and protects from a fresh read", b.Hex(), in.sent.Nonce)
	k.inflight = nil
	k.lookOK(b)
	if s, ok := k.state[b]; ok {
		s.status = Status{Kind: KindWatching}
	}
	return true
}

// tryClear says whether a stuck transaction may be forgotten: over at least 2 looks and 60 s of block time, ONE node (the one that also
// gives the head used here) says the nonce is used on chain and every hash sent at it is cleanly not found. An error, a timeout or any
// other answer restarts the count and never clears. Then no transaction of ours at that nonce can land, so a new protect cannot race it.
func (k *Keeper) tryClear(ctx context.Context, nonce uint64, hashes []common.Hash, c *clearLook) bool {
	h, ok, err := k.chain.Cleared(ctx, nonce, hashes)
	if err != nil || !ok {
		*c = clearLook{}
		return false
	}
	if c.looks++; c.looks == 1 {
		c.since = h.Time
	}
	return c.looks >= 2 && h.Time >= c.since+60
}

func (k *Keeper) finish(ctx context.Context, head Head, in *inflight, h sentHash, r *Receipt) {
	k.inflight = nil
	b := in.plan.borrower
	s := k.st(b)
	switch {
	case h.cancel:
		k.logf("loan %s: the cancel was mined; no protect was made", b.Hex())
		s.status = Status{Kind: KindWatching}
	case r.Success:
		k.logf("loan %s: protect mined (%s)", b.Hex(), h.hash.Hex())
		*s = loanState{status: Status{Kind: KindProtected}}
	default:
		k.reverted(ctx, head, s, b)
	}
}

// act looks again at a protect that has no receipt after WaitBlocks. If the loan still needs protection and the call still
// simulates, it replaces the same nonce with the call at higher fees; otherwise it cancels at the same nonce. After
// MaxBumps, or at the fee cap, it raises the stuck alert once and keeps the account blocked rather than send above it.
func (k *Keeper) act(ctx context.Context, head Head, in *inflight) {
	b := in.plan.borrower
	if in.bumps >= k.set.MaxBumps {
		k.stuckInflight(ctx, in, fmt.Sprintf("still without a receipt after %d fee bumps", in.bumps))
		return
	}
	var plan *sendPlan
	if !in.cancel {
		var o outcome
		plan, o = k.recheck(ctx, head, b)
		if k.minedNow(ctx, head, in) { // it may have mined while the recheck ran
			return
		}
		if o == outUnknown {
			k.lookFailed(ctx, head, b) // kept, never cancelled by mistake, but a minute of it is loud
			// A failed read or a revert that is not a guard error says nothing about whether protection is still needed: keep
			// the pending protect and look again next block. Cancelling here could cancel a needed protect.
			k.logf("loan %s: the recheck of the pending protect failed for a reason that is not a guard refusal; keeping it and trying again next block", b.Hex())
			return
		}
		k.lookOK(b)
	}
	k.sendReplacement(ctx, head, in, plan)
}

// sendReplacement replaces the transaction at its nonce with the plan (higher fees), or with a cancel when plan is nil.
func (k *Keeper) sendReplacement(ctx context.Context, head Head, in *inflight, plan *sendPlan) {
	b := in.plan.borrower
	var next Sent
	var err error
	if plan != nil {
		next, err = k.chain.Replace(ctx, in.sent, plan.borrower, plan.zeroTip, plan.maxRepay)
		in.plan = plan
	} else {
		next, err = k.chain.Cancel(ctx, in.sent)
		in.cancel = true
	}
	switch {
	case errors.Is(err, ErrL1FeeUnreadable):
		k.stuckInflight(ctx, in, err.Error())
	case errors.Is(err, ErrBaseFeeAboveCap):
		k.stuckInflight(ctx, in, "the cost cap is below the base fee")
	case errors.Is(err, ErrCostCap):
		k.stuckInflight(ctx, in, "the next bump would push the total cost of the transaction over the cost cap")
	case err != nil:
		var u *UnconfirmedSend
		if errors.As(err, &u) && next.Hash != (common.Hash{}) { // the node may hold it: its receipt can still come
			in.hashes = append(in.hashes, sentHash{next.Hash, in.cancel})
			in.sent = next
		}
		k.logf("loan %s: cannot replace the transaction at nonce %d: %v", b.Hex(), in.sent.Nonce, err)
	default:
		what := "replaced with a higher fee"
		if in.cancel {
			what = "cancelled with a zero-value transfer"
		}
		k.logf("loan %s: no receipt after %d blocks; nonce %d %s (%s)", b.Hex(), k.set.WaitBlocks, in.sent.Nonce, what, describe(next))
		in.sent, in.sentBlock = next, head.Number
		in.hashes = append(in.hashes, sentHash{next.Hash, in.cancel})
		in.bumps++
	}
}

// recheck reads the loan again and simulates. It gives a plan if the loan still needs protection and the call passes; nil
// with outRecovered if the loan recovered; nil with outGuardRefusal if the guard itself refuses; nil with outUnknown for any
// other failure (a read error, an empty revert, a plain revert string): nothing is decided then.
func (k *Keeper) recheck(ctx context.Context, head Head, b common.Address) (*sendPlan, outcome) {
	lr, err := k.chain.Loans(ctx, []common.Address{b})
	if err != nil || len(lr) != 1 {
		k.logf("loan %s: the recheck could not read the loan: %v", b.Hex(), err)
		return nil, outUnknown
	}
	if s, ok := k.state[b]; ok {
		s.status.WakeAt = 0 // a back-off or a wait must not stand in for a fresh look
	}
	k.rechecking = true
	defer func() { k.rechecking = false }()
	var par *Params
	plan, err := k.handle(ctx, head, lr[0], &par)
	if err != nil {
		return nil, outUnknown
	}
	if plan != nil {
		return plan, outPlan
	}
	delete(k.decisions, b)
	return nil, k.out
}

func (k *Keeper) stuckInflight(ctx context.Context, in *inflight, reason string) {
	if in.alerted || in.longSent {
		return
	}
	b := in.plan.borrower
	in.alerted = k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("Protect is stuck for %s: the transaction at nonce %d has no receipt, %s. The keeper sends nothing above it.", b.Hex(), in.sent.Nonce, reason)})
}

// recover runs once at the start: if the account has more pending than latest transactions, some earlier process left
// them in flight and their contents cannot be read reliably. It sends a cancel (a zero-value transfer to itself) at each
// gap nonce with a raised fee and waits for them to mine before any protect.
func (k *Keeper) recover(ctx context.Context) {
	latest, pending, err := k.chain.Nonces(ctx)
	if err != nil {
		k.logf("cannot read the keeper nonces, so no protect is sent until recovery works: %v", err)
		return // recovered stays false: the keeper is busy and tries again next cycle
	}
	have := map[uint64]bool{}
	for _, r := range k.recovery {
		have[r.sent.Nonce] = true
	}
	ok := true
	for n := latest; n < pending; n++ {
		if have[n] {
			continue
		}
		sent, err := k.chain.CancelNonce(ctx, n, 0)
		if err != nil {
			k.logf("cannot cancel the pending transaction at nonce %d, so no protect is sent until it is cleared: %v", n, err)
			ok = false
			continue
		}
		k.logf("restart: a transaction is pending at nonce %d; sent a cancel to clear it", n)
		k.recovery = append(k.recovery, &recovering{sent: sent, hashes: []common.Hash{sent.Hash}})
	}
	k.recovered = ok
}

func (k *Keeper) advanceRecovery(ctx context.Context, head Head) {
	var left []*recovering
	for _, r := range k.recovery {
		mined := false
		for _, h := range r.hashes {
			if rc, err := k.chain.Receipt(ctx, h); err == nil && rc != nil {
				mined = true
			}
		}
		if mined {
			k.logf("restart: nonce %d is clear", r.sent.Nonce)
			continue
		}
		if r.sentBlock == 0 {
			r.sentBlock = head.Number
		}
		if r.since == 0 {
			r.since = max(head.Time, 1)
		}
		if head.Time >= r.since+stuckAfter {
			r.long = true
			if !r.longSent {
				r.longSent = k.alert(ctx, Alert{Kind: AlertProtectStuck, Text: fmt.Sprintf("The keeper's restart cancel at nonce %d has had no result for %d s. No protect is sent until it clears.", r.sent.Nonce, stuckAfter)})
			}
			if k.tryClear(ctx, r.sent.Nonce, r.hashes, &r.clear) {
				k.logf("restart: nonce %d is used on chain and none of our transactions at it is known; it is clear", r.sent.Nonce)
				continue
			}
		}
		if head.Number >= r.sentBlock && head.Number-r.sentBlock >= k.set.WaitBlocks { // a node that lags can give a lower head
			next, err := k.chain.Cancel(ctx, r.sent)
			switch {
			case errors.Is(err, ErrCostCap):
				if !r.alerted {
					r.alerted = true
					k.alert(ctx, Alert{Kind: AlertProtectStuck, Text: fmt.Sprintf("The keeper cannot clear its pending transaction at nonce %d: the cancel would pass the cost cap.", r.sent.Nonce)})
				}
			case err == nil:
				r.sent, r.sentBlock = next, head.Number
				r.hashes = append(r.hashes, next.Hash)
				r.attempts++
			}
		}
		left = append(left, r)
	}
	if len(k.recovery) > 0 && len(left) == 0 {
		k.logf("restart: every pending transaction is clear; the keeper resumes")
	}
	k.recovery = left
}

// describe is the fee line of a sent transaction for the log: gas, both fee fields, the base fee and Base's L1 data fee.
func describe(s Sent) string {
	if s.FeeCap == nil {
		return "no fee data"
	}
	return fmt.Sprintf("gas %d, maxFeePerGas %s, maxPriorityFeePerGas %s, base fee %s, L1 fee %s wei", s.Gas, s.FeeCap, s.TipCap, s.BaseFee, s.L1Fee)
}

// Inflight is the transaction the keeper has on the network now, if any.
func (k *Keeper) Inflight() (Sent, bool) {
	if k.inflight == nil {
		return Sent{}, false
	}
	return k.inflight.sent, true
}

// dropped says whether the node has lost the transaction: no receipt, and in more than one look, over at least DropAfter seconds
// of block time, no node knew any of its hashes. A node drops a pending transaction whose fee cap falls under the base fee.
// Waiting on it would be for ever. A count of looks alone is not enough: with a block every 0.2 s two looks are under 1 s, which
// a node that is a little behind can cover while it still holds the transaction.
func (k *Keeper) dropped(ctx context.Context, head Head, in *inflight) bool {
	for _, h := range in.hashes {
		known, err := k.chain.Known(ctx, h.hash)
		if err != nil || known {
			in.missing, in.missingSince, in.lost = 0, 0, false
			return false
		}
	}
	if in.lost {
		return true
	}
	if in.missing == 0 {
		in.missingSince = head.Time
	}
	in.missing++
	return in.missing >= 2 && head.Time >= in.missingSince && head.Time-in.missingSince >= k.set.DropAfter
}

// resendDropped sends a dropped protect again at the same nonce under the cap rules (the same path as a replacement), if the
// loan still needs protection and the call still simulates. If not, there is nothing to cancel: the nonce is free.
func (k *Keeper) resendDropped(ctx context.Context, head Head, in *inflight) {
	b := in.plan.borrower
	k.logf("loan %s: the node dropped the transaction at nonce %d (no receipt, not in its pool)", b.Hex(), in.sent.Nonce)
	in.missing, in.missingSince, in.lost = 0, 0, false
	if !in.cancel {
		plan, o := k.recheck(ctx, head, b)
		if o == outUnknown {
			k.logf("loan %s: the recheck of the dropped protect failed for a reason that is not a guard refusal; trying again next block", b.Hex())
			k.lookFailed(ctx, head, b)
			in.lost = true // still dropped: look again next block
			return
		}
		if plan != nil {
			k.sendReplacement(ctx, head, in, plan)
			return
		}
	}
	k.logf("loan %s: nothing to resend; the nonce is free", b.Hex())
	k.inflight = nil
	if s, ok := k.state[b]; ok {
		s.status = Status{Kind: KindWatching}
	}
}

// Idle says whether the keeper has nothing in flight: no protect or cancel waits for a receipt.
func (k *Keeper) Idle() bool { return !k.busy() }

// minedNow reads the receipts of the in-flight transaction once more and records the result if one is there.
func (k *Keeper) minedNow(ctx context.Context, head Head, in *inflight) bool {
	for _, h := range in.hashes {
		if r, err := k.chain.Receipt(ctx, h.hash); err == nil && r != nil {
			k.finish(ctx, head, in, h, r)
			return true
		}
	}
	return false
}
