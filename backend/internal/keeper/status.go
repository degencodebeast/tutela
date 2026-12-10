package keeper

import "github.com/ethereum/go-ethereum/common"

// Kind is what the keeper reports for one loan.
type Kind string

const (
	KindWatching Kind = "watching"
	// KindWaiting: a wait that is not a failure (cooldown, budget window, the budget remainder, prices settling).
	KindWaiting Kind = "waiting"
	// KindNeedsYou: a borrower-state cause. No retry loop and no stuck alert.
	KindNeedsYou Kind = "needs you"
	// KindStoppedByUser: the Taker withdraw allowance is 0 (set on Aave). No alert.
	KindStoppedByUser Kind = "stopped by user"
	// KindStuck: N counted failures. A market cause, with an alert and a back-off.
	KindStuck Kind = "protect stuck"
	// KindProtected: the last protect was sent and mined.
	KindProtected Kind = "protected"
)

// Status is one loan's state as the keeper sees it.
type Status struct {
	Kind     Kind
	Detail   string
	Failures int
	// WakeAt is the block time before which the keeper does nothing for this loan (0: none).
	WakeAt uint64
}

// Alert is one message for the operator.
type Alert struct {
	Kind     string
	Text     string
	Borrower common.Address
}

// Alerts kinds.
const (
	AlertProtectStuck = "protect-stuck"
	AlertRPCDown      = "rpc-down"
	AlertRPCUp        = "rpc-up"
	AlertLowGas       = "low-gas"
	// AlertLogsDown: the rule scan cannot read the guard logs (at once on a fresh start, after a while later). AlertLogsUp ends it.
	AlertLogsDown = "logs-down"
	AlertLogsUp   = "logs-up"
	// AlertLogNodeDown: the log node failed while the main node answers the log queries (own kind: own 10-minute limit).
	AlertLogNodeDown = "log-node-down"
	AlertLogNodeUp   = "log-node-up"
	// AlertStuckSummary: loans whose protect-stuck alert the limit held back (one summary each 10 minutes).
	AlertStuckSummary = "protect-stuck-summary"
	// AlertIdleDown: the loans that are not watched cannot be read (the watched ones are not affected).
	AlertIdleDown = "idle-read-down"
	// AlertIdleFull: the idle set is at its cap and the rule scan stopped.
	AlertIdleFull = "idle-full"
)
