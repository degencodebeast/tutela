package loan

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"github.com/ethereum/go-ethereum"
	"log"
	"math/big"
	"slices"
	"sort"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"

	"tutela/backend/internal/config"
	"tutela/backend/internal/logindex"
	"tutela/backend/internal/rpcerr"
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

// The index timing, by mode. Base makes a block every 0.2 s. On the real chain the newest blocks (HistoryMargin) are read
// a little later, and the recent HistoryOverlap blocks (about 13 s) are read again each pass, so a reorg shows. A receipt
// reaches the page about HistoryMargin blocks (1 s) plus one poll (2 s) after its block. A fork has no reorgs and makes
// a block only when it is sent one, so it reads to the head and polls each 0.25 s; a head that falls back is a restart.
const (
	HistoryMargin       = 5
	HistoryMaxLag       = 25
	HistoryNodeCooldown = 15 * time.Second
	HistoryOverlap      = 64
	HistoryPoll         = 2 * time.Second
	ForkHistoryPoll     = time.Second
	HistoryStaleAfter   = 30 * time.Second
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
		Key:         historyKey(receiptEventID(r.cfg.GuardABI)),
		Range:       o.Range,
		Margin:      HistoryMargin,
		MaxLag:      HistoryMaxLag,
		Overlap:     HistoryOverlap,
		Poll:        HistoryPoll,
		MaxBackoff:  HistoryMaxBackoff,
		StaleAfter:  HistoryStaleAfter,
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
	// Logs from a log-only node (it may be a third party) are hints: each one is checked once against the main node's own
	// transaction receipt before the page shows it.
	r.confirmLogs = len(o.LogNodes) > 0
	r.history = logindex.New(cfg)
	return r.history
}

func receiptEventID(guardABI abi.ABI) common.Hash {
	return guardABI.Events["Receipt"].ID
}

// historyKey says which borrower a stored log belongs to: the guard's Receipt has the borrower as its first indexed field,
// the spoke's LiquidationCall as its third. Any other log is not stored.
func historyKey(receiptID common.Hash) func(types.Log) (common.Hash, bool) {
	return func(l types.Log) (common.Hash, bool) {
		if len(l.Topics) != 4 {
			return common.Hash{}, false
		}
		switch l.Topics[0] {
		case receiptID:
			return l.Topics[1], true
		case liquidationTopic:
			return l.Topics[3], true
		}
		return common.Hash{}, false
	}
}

// historyOf reads the borrower's receipts and latest liquidation from the index. The second result says whether the
// history is complete. A log that does not decode makes it incomplete; it never fails the read.
func (r *Reader) historyOf(ctx context.Context, borrower common.Address) (receipts []Receipt, liquidations []Liquidation, complete bool, err error) {
	if r.history == nil {
		return nil, nil, false, nil
	}
	complete = r.history.Status().Complete
	decoder, err := newReceiptDecoder(r.cfg.GuardABI)
	if err != nil {
		return nil, nil, false, err
	}
	receiptID := receiptEventID(r.cfg.GuardABI)
	key := common.BytesToHash(borrower.Bytes())
	logs := r.history.For(key)
	extra := map[logKey]bool{}
	if r.confirmLogs {
		logs, extra = r.withKept(logs, key)
	}
	for _, l := range logs {
		if r.confirmLogs {
			var ok bool
			var err error
			if extra[keyOfLog(l)] {
				ok, err = r.stillThere(ctx, l)
			} else {
				ok, err = r.confirmed(ctx, l)
			}
			if err != nil {
				complete = false // the main node could not say yet: the log is held back, and the history is not complete
				continue
			}
			if !ok {
				continue
			}
		}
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

// confirmed checks a hinted log once against the main node's receipt of its transaction: the transaction succeeded, and the receipt
// holds a log with the same block, index, address, topics and data. A definite mismatch is dropped and logged, and is not asked
// again. A main node that cannot answer yet (or does not know the transaction) is an error: nothing is kept, and the next read asks again.
func (r *Reader) confirmed(ctx context.Context, l types.Log) (bool, error) {
	key := keyOfLog(l)
	if v, ok := r.confirmedLogs.Load(key); ok {
		return v.(bool), nil
	}
	match, err := r.matchesMain(ctx, l)
	if err != nil {
		return false, err
	}
	if match {
		r.keptLogs.Store(key, l)
		r.checkedAt.Store(key, time.Now())
	} else {
		log.Printf("log index: a log from the log node does not match the main node's receipt of its transaction: dropped (block %d)", l.BlockNumber)
	}
	r.confirmedLogs.Store(key, match)
	return match, nil
}

func keyOfLog(l types.Log) logKey { return logKey{l.BlockNumber, l.BlockHash, l.TxHash, l.Index} }

// withKept adds the confirmed logs of the borrower that the index no longer holds (a hinted node that omitted them on a re-read, or a
// reorg), and says which they are. A confirmed log is never deleted by an empty re-read: stillThere asks the main node.
func (r *Reader) withKept(logs []types.Log, borrower common.Hash) ([]types.Log, map[logKey]bool) {
	present := map[logKey]bool{}
	for _, l := range logs {
		present[keyOfLog(l)] = true
	}
	extra := map[logKey]bool{}
	of := historyKey(receiptEventID(r.cfg.GuardABI))
	r.keptLogs.Range(func(k, v any) bool {
		l := v.(types.Log)
		if who, ok := of(l); ok && who == borrower && !present[k.(logKey)] {
			logs = append(logs, l)
			extra[k.(logKey)] = true
		}
		return true
	})
	sort.SliceStable(logs, func(a, b int) bool {
		if logs[a].BlockNumber != logs[b].BlockNumber {
			return logs[a].BlockNumber < logs[b].BlockNumber
		}
		return logs[a].Index < logs[b].Index
	})
	return logs, extra
}

// recheckEvery is how long a confirmed log that the index lost is trusted before the main node is asked again.
const recheckEvery = 30 * time.Second

// stillThere asks the main node whether a confirmed log that the index no longer holds is still in its transaction receipt. A main
// node that cannot answer keeps the log; a node that no longer has the transaction or the log drops it for good.
func (r *Reader) stillThere(ctx context.Context, l types.Log) (bool, error) {
	key := keyOfLog(l)
	if at, ok := r.checkedAt.Load(key); ok && time.Since(at.(time.Time)) < recheckEvery {
		return true, nil
	}
	match, err := r.matchesMain(ctx, l)
	if err != nil {
		return true, nil
	}
	if !match {
		r.keptLogs.Delete(key)
		r.confirmedLogs.Store(key, false)
		log.Printf("log index: a shown log is gone from the main node's receipt: dropped (block %d)", l.BlockNumber)
		return false, nil
	}
	r.checkedAt.Store(key, time.Now())
	return true, nil
}

// matchesMain compares the log with the main node's receipt of its transaction. A transaction the main node does not know is an error
// when it has not been seen before, so the log is held back and asked again.
func (r *Reader) matchesMain(ctx context.Context, l types.Log) (bool, error) {
	receipt, err := r.eth.TransactionReceipt(ctx, l.TxHash)
	if err != nil {
		if _, seen := r.keptLogs.Load(keyOfLog(l)); seen && errors.Is(err, ethereum.NotFound) {
			return false, nil
		}
		return false, rpcerr.Safe(err)
	}
	match := receipt.Status == types.ReceiptStatusSuccessful && (l.BlockHash == (common.Hash{}) || receipt.BlockHash == l.BlockHash)
	if match {
		match = false
		for _, got := range receipt.Logs {
			if got.Index == l.Index && got.BlockNumber == l.BlockNumber && got.Address == l.Address && bytes.Equal(got.Data, l.Data) && slices.Equal(got.Topics, l.Topics) {
				match = true
				break
			}
		}
	}
	return match, nil
}

type logKey struct {
	block uint64
	hash  common.Hash
	tx    common.Hash
	index uint
}
