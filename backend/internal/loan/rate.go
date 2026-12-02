package loan

import (
	"context"
	"fmt"
	"math/big"
	"sort"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/rpcerr"
)

const hubABIJSON = `[{"type":"function","name":"getAssetDrawnRate","stateMutability":"view",
 "inputs":[{"name":"assetId","type":"uint256"}],"outputs":[{"name":"","type":"uint256"}]}]`

var hubABI = mustABI(hubABIJSON)

// ReadBorrowRate reads the variable rate Aave charges now on USDC drawn debt, as a yearly rate in RAY (1e27).
// The USDC reserve names its hub and asset id; the hub holds the rate. It is read live and never cached.
func (r *Reader) ReadBorrowRate(ctx context.Context) (*big.Int, error) {
	res, err := readReserve(ctx, r.eth, r.cfg.Spoke, usdcReserve)
	if err != nil {
		return nil, fmt.Errorf("usdc reserve: %w", rpcerr.Safe(err))
	}
	input, err := hubABI.Pack("getAssetDrawnRate", big.NewInt(int64(res.AssetId)))
	if err != nil {
		return nil, err
	}
	hub := res.Hub
	out, err := r.eth.CallContract(ctx, ethereum.CallMsg{To: &hub, Data: input}, nil)
	if err != nil {
		return nil, fmt.Errorf("drawn rate: %w", rpcerr.Safe(err))
	}
	vals, err := hubABI.Unpack("getAssetDrawnRate", out)
	if err != nil {
		return nil, err
	}
	return vals[0].(*big.Int), nil
}

// StockReserve is one stock the borrow screen may take as a deposit.
type StockReserve struct {
	ReserveID  int
	Symbol     string
	Decimals   uint8
	Underlying common.Address
}

// ReadStockReserves lists the configured stock reserves with their token and decimals, read live from the spoke.
func (r *Reader) ReadStockReserves(ctx context.Context) ([]StockReserve, error) {
	var out []StockReserve
	for id, symbol := range reserveSymbols {
		if !IsStockReserve(id) {
			continue
		}
		res, err := readReserve(ctx, r.eth, r.cfg.Spoke, id)
		if err != nil {
			return nil, fmt.Errorf("reserve %d: %w", id, rpcerr.Safe(err))
		}
		out = append(out, StockReserve{ReserveID: id, Symbol: symbol, Decimals: res.Decimals, Underlying: res.Underlying})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ReserveID < out[j].ReserveID })
	return out, nil
}
