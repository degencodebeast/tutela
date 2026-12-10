package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"

	"tutela/backend/internal/rpcerr"
)

// liquidationSig is the spoke's LiquidationCall event (indexed: collateral reserve, debt reserve, user). Its topic was read off a real
// liquidation on the fork (the topic hash of this signature equals the log's first topic).
const liquidationSig = "LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"

var liquidationTopic = crypto.Keccak256Hash([]byte(liquidationSig))

// liquidationWords is the number of 32-byte words of the event's non-indexed data: liquidator, receiveShares, debtAmountRestored,
// drawnSharesLiquidated, the premium delta (three words), collateralAmountRemoved, collateralSharesLiquidated, collateralSharesToLiquidator.
const liquidationWords = 10

// Liquidation is one liquidation call of the spoke against the borrower: a liquidator repaid DebtRepaid (debt reserve units, USDC with
// 6 decimals) and took CollateralSeized (collateral reserve units, the stock with StockDecimals).
type Liquidation struct {
	TxHash              common.Hash
	BlockNumber         uint64
	Liquidator          common.Address
	CollateralReserveID int
	DebtReserveID       int
	StockSymbol         string
	StockDecimals       uint8
	DebtRepaid          *big.Int
	CollateralSeized    *big.Int
	// RestoredPremiumRay is the premium debt the call restored, in ray (1e27 per USDC unit): the third word of the premium delta. DebtRepaid does not include it.
	RestoredPremiumRay *big.Int
}

// Liquidations lists the spoke's LiquidationCall events for the borrower, from the deploy block, in bounded block ranges
// (the same bounds as Receipts).
func (r *Reader) Liquidations(ctx context.Context, borrower common.Address) ([]Liquidation, error) {
	head, err := r.eth.BlockNumber(ctx)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	var out []Liquidation
	for from := r.cfg.DeployBlock; from <= head; from += ReceiptBlockRange {
		to := min(from+ReceiptBlockRange-1, head)
		logs, err := r.eth.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(from),
			ToBlock:   new(big.Int).SetUint64(to),
			Addresses: []common.Address{r.cfg.Spoke},
			Topics:    [][]common.Hash{{liquidationTopic}, nil, nil, {common.BytesToHash(borrower.Bytes())}},
		})
		if err != nil {
			return nil, rpcerr.Safe(err)
		}
		for _, l := range logs {
			lq, err := decodeLiquidation(l)
			if err != nil {
				return nil, err
			}
			out = append(out, lq)
		}
	}
	return out, nil
}

// decodeLiquidation turns a LiquidationCall log of the spoke into a Liquidation.
func decodeLiquidation(l types.Log) (Liquidation, error) {
	if len(l.Topics) != 4 {
		return Liquidation{}, fmt.Errorf("liquidation log has %d topics, want 4", len(l.Topics))
	}
	if len(l.Data) != 32*liquidationWords {
		return Liquidation{}, errors.New("liquidation log has an unexpected size")
	}
	word := func(i int) *big.Int { return new(big.Int).SetBytes(l.Data[32*i : 32*(i+1)]) }
	collateral := int(new(big.Int).SetBytes(l.Topics[1].Bytes()).Int64())
	return Liquidation{
		TxHash:              l.TxHash,
		BlockNumber:         l.BlockNumber,
		Liquidator:          common.BytesToAddress(l.Data[12:32]),
		CollateralReserveID: collateral,
		DebtReserveID:       int(new(big.Int).SetBytes(l.Topics[2].Bytes()).Int64()),
		StockSymbol:         ReserveSymbol(collateral),
		DebtRepaid:          word(2),
		CollateralSeized:    word(7),
		RestoredPremiumRay:  word(6),
	}, nil
}
