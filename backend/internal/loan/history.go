package loan

import (
	"errors"
	"fmt"
	"math/big"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"

	"tutela/backend/internal/config"
	"tutela/backend/internal/logindex"
)

// HistoryOptions sets the log index of a reader.
type HistoryOptions struct {
	// LogNode is asked for logs before the main node (a node that only serves logs). Nil: the main node only.
	LogNode logindex.Node
	// Range is the widest log query in blocks; 0 gives ReceiptBlockRange.
	Range uint64
	// Logf receives status lines; they never hold an RPC address.
	Logf func(format string, args ...any)
}

// The index timing, by mode. Base makes a block every 0.2 s. On the real chain the newest blocks (HistoryMargin) are read
// a little later, and the recent HistoryOverlap blocks (about 13 s) are read again each pass, so a reorg shows. A receipt
// reaches the page about HistoryMargin blocks (0.6 s) plus one poll (2 s) after its block. A fork has no reorgs and makes
// a block only when it is sent one, so it reads to the head and polls each 0.25 s; a head that falls back is a restart.
const (
	HistoryMargin     = 3
	HistoryOverlap    = 64
	HistoryPoll       = 2 * time.Second
	ForkHistoryPoll   = time.Second
	HistoryStaleAfter = 30 * time.Second
	HistoryMaxBackoff = 30 * time.Second
)

// EnableHistory gives the reader its log index and returns it. The caller runs idx.Run with the process's own context.
// Read answers receipts and liquidations from the index and makes no log query. Call it before the reader serves.
func (r *Reader) EnableHistory(o HistoryOptions) *logindex.Index {
	nodes := []logindex.Node{r.eth}
	if o.LogNode != nil {
		nodes = []logindex.Node{o.LogNode, r.eth}
	}
	cfg := logindex.Config{
		Nodes:      nodes,
		From:       r.cfg.DeployBlock,
		Addresses:  []common.Address{r.cfg.Guard, r.cfg.Spoke},
		Topic0:     []common.Hash{receiptEventID(r.cfg.GuardABI), liquidationTopic},
		Key:        historyKey(receiptEventID(r.cfg.GuardABI)),
		Range:      o.Range,
		Margin:     HistoryMargin,
		Overlap:    HistoryOverlap,
		Poll:       HistoryPoll,
		MaxBackoff: HistoryMaxBackoff,
		StaleAfter: HistoryStaleAfter,
		Logf:       o.Logf,
	}
	if cfg.Range == 0 {
		cfg.Range = ReceiptBlockRange
	}
	if r.cfg.Mode == config.ModeFork {
		cfg.Margin, cfg.Overlap, cfg.Poll = 0, 0, ForkHistoryPoll
	}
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
func (r *Reader) historyOf(borrower common.Address) (receipts []Receipt, liquidations []Liquidation, complete bool, err error) {
	if r.history == nil {
		return nil, nil, false, nil
	}
	complete = r.history.Status().Complete
	decoder, err := newReceiptDecoder(r.cfg.GuardABI)
	if err != nil {
		return nil, nil, false, err
	}
	receiptID := receiptEventID(r.cfg.GuardABI)
	for _, l := range r.history.For(common.BytesToHash(borrower.Bytes())) {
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
