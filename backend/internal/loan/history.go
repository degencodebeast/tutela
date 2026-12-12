package loan

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"github.com/ethereum/go-ethereum"
	"math/big"
	"slices"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"

	"tutela/backend/internal/config"
	"tutela/backend/internal/logindex"
)

// HistoryOptions sets the log index of a reader.
type HistoryOptions struct {
	// LogNodes are asked for logs, in order, before the main node (nodes that only serve logs; their logs are hints). None: the main
	// node only. They are named "log 1", "log 2" in log lines.
	LogNodes []logindex.Node
	// Range is the widest log query in blocks; 0 gives ReceiptBlockRange.
	Range uint64
	// Poll is the wait between index passes; 0 gives the default of the mode.
	Poll time.Duration
	// Logf receives status lines; they never hold an RPC address.
	Logf func(format string, args ...any)
}

// The index timing, by mode. Base makes a block every 0.2 s (BaseBlockTime, measured: 5 blocks a second), so the margin and the lag are sized in seconds of
// block time and turned into block counts. On the real chain the newest blocks (HistoryMargin, 10 s) are read a little later, the cursor may be up to
// HistoryMaxLag (50 s) behind the head before the page says the history is still being read, and the recent HistoryOverlap blocks (about 13 s) are read
// again each pass, so a reorg shows. A receipt reaches the page about HistoryMargin (10 s) plus one poll (2 s) after its block. A fork has no reorgs and
// makes a block only when it is sent one, so it reads to the head and polls each 0.25 s; a head that falls back is a restart.
const (
	BaseBlockTime       = 200 * time.Millisecond
	historyMarginTime   = 10 * time.Second
	historyMaxLagTime   = 50 * time.Second
	HistoryMargin       = uint64(historyMarginTime / BaseBlockTime)
	HistoryMaxLag       = uint64(historyMaxLagTime / BaseBlockTime)
	HistoryNodeCooldown = 15 * time.Second
	HistoryOverlap      = 64
	HistoryPoll         = 2 * time.Second
	ForkHistoryPoll     = 250 * time.Millisecond
	baseStaleAfter      = 20 * time.Second
	forkStaleAfter      = 10 * time.Second
	HistoryMaxBackoff   = 30 * time.Second
)

// EnableHistory gives the reader its log index and returns it. The caller runs idx.Run with the process's own context.
// Read answers receipts and liquidations from the index and makes no log query. Call it before the reader serves.
func (r *Reader) EnableHistory(o HistoryOptions) *logindex.Index {
	nodes := append(append([]logindex.Node{}, o.LogNodes...), r.eth)
	names := make([]string, len(nodes))
	for k := range o.LogNodes {
		names[k] = fmt.Sprintf("log %d", k+1)
	}
	names[len(nodes)-1] = "main"
	cfg := logindex.Config{
		Nodes:       nodes,
		Names:       names,
		Cooldown:    HistoryNodeCooldown,
		RefusalWait: 200 * time.Millisecond,
		From:        r.cfg.DeployBlock,
		Addresses:   []common.Address{r.cfg.Guard, r.cfg.Spoke},
		Topic0:      []common.Hash{receiptEventID(r.cfg.GuardABI), liquidationTopic},
		Key:         historyKey(receiptEventID(r.cfg.GuardABI), r.cfg.Guard, r.cfg.Spoke),
		Range:       o.Range,
		Margin:      HistoryMargin,
		MaxLag:      HistoryMaxLag,
		Overlap:     HistoryOverlap,
		Poll:        HistoryPoll,
		MaxBackoff:  HistoryMaxBackoff,
		Logf:        o.Logf,
	}
	if cfg.Range == 0 {
		cfg.Range = ReceiptBlockRange
	}
	if r.cfg.Mode == config.ModeFork {
		cfg.Margin, cfg.MaxLag, cfg.Overlap, cfg.Poll = 0, 0, 0, ForkHistoryPoll
		cfg.DropOnRewind = true
	}
	if o.Poll > 0 {
		cfg.Poll = o.Poll
	}
	// Logs from a log-only node (it may be a third party) are hints: the background pass confirms each one against the main node's own
	// transaction receipt before any page shows it.
	if len(o.LogNodes) > 0 {
		cfg.Confirm = r.verdictOf
	}
	cfg.StaleAfter = HistoryStaleAfter(r.cfg.Mode, cfg.Poll)
	r.historySlack = cfg.Margin + cfg.MaxLag
	r.history = logindex.New(cfg)
	return r.history
}

func receiptEventID(guardABI abi.ABI) common.Hash {
	return guardABI.Events["Receipt"].ID
}

// historyKey says which borrower a stored log belongs to: the guard's Receipt has the borrower as its first indexed field,
// the spoke's LiquidationCall as its third. Any other log is not stored.
func historyKey(receiptID common.Hash, guard, spoke common.Address) func(types.Log) (common.Hash, bool) {
	return func(l types.Log) (common.Hash, bool) {
		if len(l.Topics) != 4 {
			return common.Hash{}, false
		}
		switch l.Topics[0] {
		case receiptID:
			return l.Topics[1], l.Address == guard
		case liquidationTopic:
			return l.Topics[3], l.Address == spoke
		}
		return common.Hash{}, false
	}
}

// historyOf reads the borrower's receipts and liquidations from the index and makes no call to any node. complete is false while the
// index is behind or has a log of THIS borrower that the main node has not confirmed yet. A log that does not decode makes it incomplete;
// it never fails the read.
//
// head is the block of this read (0: unknown). The index's own Complete says its last pass reached the head IT saw; a block mined since then
// (a liquidation a second ago) is not in it yet, so the history is complete only when the index also covers this read's head, with the
// index's own margin rule.
func (r *Reader) historyOf(borrower common.Address, head uint64) (receipts []Receipt, liquidations []Liquidation, complete bool, err error) {
	if r.history == nil {
		return nil, nil, false, nil
	}
	decoder, err := newReceiptDecoder(r.cfg.GuardABI)
	if err != nil {
		return nil, nil, false, err
	}
	receiptID := receiptEventID(r.cfg.GuardABI)
	key := common.BytesToHash(borrower.Bytes())
	st := r.history.Status()
	complete = st.Complete && head != 0 && head+1 <= st.Next+r.historySlack && r.history.Pending(key) == 0
	for _, l := range r.history.For(key) {
		switch l.Topics[0] {
		case receiptID:
			rc, err := decoder.decode(l)
			if err != nil {
				return receipts, liquidations, false, err
			}
			receipts = append(receipts, rc)
		case liquidationTopic:
			lq, err := decodeLiquidation(l)
			if err != nil {
				return receipts, liquidations, false, err
			}
			liquidations = append(liquidations, lq)
		}
	}
	return receipts, liquidations, complete, nil
}

// receiptAmountFields are the non-indexed fields of the Receipt event the page shows.
var receiptAmountFields = []string{
	"repay", "stockWithdrawn", "stockSold", "stockResupplied", "usdcReceived", "oraclePrice", "twapPrice", "floorPrice",
	"fee", "tip", "healthFactorBefore", "healthFactorAfter",
}

// receiptDecoder turns a Receipt log of the guard into a Receipt.
type receiptDecoder struct {
	event abi.Event
	index map[string]int
}

func newReceiptDecoder(guardABI abi.ABI) (receiptDecoder, error) {
	event, ok := guardABI.Events["Receipt"]
	if !ok {
		return receiptDecoder{}, errors.New("the guard ABI has no Receipt event")
	}
	index := map[string]int{}
	for i, in := range event.Inputs.NonIndexed() {
		index[in.Name] = i
	}
	for _, name := range receiptAmountFields {
		if _, ok := index[name]; !ok {
			return receiptDecoder{}, fmt.Errorf("the Receipt event has no %s", name)
		}
	}
	return receiptDecoder{event: event, index: index}, nil
}

func (d receiptDecoder) decode(l types.Log) (Receipt, error) {
	// Topics: event id, borrower, stock, caller (the indexed fields in the event's order).
	if len(l.Topics) != 4 {
		return Receipt{}, fmt.Errorf("receipt log has %d topics, want 4", len(l.Topics))
	}
	values, err := d.event.Inputs.NonIndexed().Unpack(l.Data)
	if err != nil {
		return Receipt{}, err
	}
	amount := func(name string) *big.Int { return values[d.index[name]].(*big.Int) }
	stock := new(big.Int).SetBytes(l.Topics[2].Bytes())
	return Receipt{
		TxHash:             l.TxHash,
		BlockNumber:        l.BlockNumber,
		Caller:             common.BytesToAddress(l.Topics[3].Bytes()),
		HealthFactor:       amount("healthFactorAfter"),
		Borrower:           common.BytesToAddress(l.Topics[1].Bytes()),
		StockReserveID:     int(stock.Int64()),
		StockSymbol:        ReserveSymbol(int(stock.Int64())),
		Repay:              amount("repay"),
		StockWithdrawn:     amount("stockWithdrawn"),
		StockSold:          amount("stockSold"),
		StockResupplied:    amount("stockResupplied"),
		UsdcReceived:       amount("usdcReceived"),
		OraclePrice:        amount("oraclePrice"),
		TwapPrice:          amount("twapPrice"),
		FloorPrice:         amount("floorPrice"),
		Fee:                amount("fee"),
		Tip:                amount("tip"),
		HealthFactorBefore: amount("healthFactorBefore"),
	}, nil
}

// verdictOf is the main node's word on a hinted log: its receipt of the transaction must show success and hold the same log (block,
// index, address, topics, data). A transaction the main node does not know is a mismatch (it may be on another side of a reorg; the index
// asks again a few times before it drops the log). Any other error is unknown. It runs in the background pass, never in a page read.
func (r *Reader) verdictOf(ctx context.Context, l types.Log) logindex.Verdict {
	receipt, err := r.eth.TransactionReceipt(ctx, l.TxHash)
	if err != nil {
		if errors.Is(err, ethereum.NotFound) {
			return logindex.VerdictMismatch
		}
		return logindex.VerdictUnknown
	}
	if receipt.Status != types.ReceiptStatusSuccessful || (l.BlockHash != (common.Hash{}) && receipt.BlockHash != l.BlockHash) {
		return logindex.VerdictMismatch
	}
	for _, got := range receipt.Logs {
		if got.Index == l.Index && got.BlockNumber == l.BlockNumber && got.Address == l.Address && bytes.Equal(got.Data, l.Data) && slices.Equal(got.Topics, l.Topics) {
			return logindex.VerdictMatch
		}
	}
	return logindex.VerdictMismatch
}

// HistoryStaleAfter is how old the last good pass may be and the history still be called complete: 20 s on Base, 10 s on a fork, and never
// under three polls (an allowed slow poll must not keep it incomplete for good).
func HistoryStaleAfter(mode config.Mode, poll time.Duration) time.Duration {
	d := baseStaleAfter
	if mode == config.ModeFork {
		d = forkStaleAfter
	}
	return max(d, 3*poll)
}
