package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/health"
	"tutela/backend/internal/nodeguard"
)

// ReadInputs reads the loan's collateral, debt and prices live, as ReadHealth does, without computing a view. The reads go in at most three
// Multicall3 batches (ReadAll), each holding every read whose arguments are known by then: (1) the account data, the oracle, the reserve
// count, the debt and the USDC reserve; (2) each reserve's status, supplied amount, reserve data and position, and Aave's price of every
// stock and of USDC; (3) the collateral factor of each reserve the loan uses. The answer and the errors are those of the reads one by one:
// a read the answer needs that failed fails the read, and a read the one-by-one path would not have made (the details of a reserve the loan
// does not use) is not looked at.
func (r *Reader) ReadInputs(ctx context.Context, borrower common.Address) (Inputs, error) {
	ctx = nodeguard.WithPreview(ctx) // the weekend line and the estimate: previews, no transaction depends on them
	spoke, usdc := r.cfg.Spoke, big.NewInt(usdcReserve)
	first, err := ReadAll(ctx, r.eth, []Read{
		{spoke, SpokeABI, "getUserAccountData", []any{borrower}},
		{spoke, positionsABI, "ORACLE", nil},
		{spoke, positionsABI, "getReserveCount", nil},
		{spoke, positionsABI, "getUserTotalDebt", []any{usdc, borrower}},
		{spoke, positionsABI, "getReserve", []any{usdc}},
	})
	if err != nil {
		return Inputs{}, fmt.Errorf("spoke read: %w", err)
	}
	acct, oracleAns, countAns, debtAns, usdcAns := first[0], first[1], first[2], first[3], first[4]
	if acct.Err != nil {
		return Inputs{}, fmt.Errorf("spoke read: %w", acct.Err)
	}
	data := *abi.ConvertType(acct.Out[0], new(AccountData)).(*AccountData)
	if data.BorrowCount.Sign() == 0 {
		return Inputs{}, nil
	}
	pos, debt, err := r.readPositionsBatched(ctx, borrower, oracleAns, countAns, debtAns, usdcAns)
	if err != nil {
		return Inputs{}, err
	}
	return Inputs{HasLoan: true, HealthFactor: data.HealthFactor, Collateral: pos.collateral, Debt: debt, StockPrices: pos.stockPrices}, nil
}

type positionsRead struct {
	collateral  []health.Collateral
	stockPrices []StockPrice
}

// reserveSlot is what batch 2 says about one reserve, in the order readCollateral reads it.
type reserveSlot struct {
	err        error
	used       bool // collateral with an amount: it needs its collateral factor and its price
	amount     *big.Int
	reserve    reserveData
	position   userPosition
	factorRead int // index in batch 3
}

func (r *Reader) readPositionsBatched(ctx context.Context, user common.Address, oracleAns, countAns, debtAns, usdcAns Answer) (positionsRead, health.Debt, error) {
	fail := func(err error) (positionsRead, health.Debt, error) {
		return positionsRead{}, health.Debt{}, fmt.Errorf("positions: %w", err)
	}
	if oracleAns.Err != nil {
		return fail(oracleAns.Err)
	}
	if countAns.Err != nil {
		return fail(countAns.Err)
	}
	spoke, oracle := r.cfg.Spoke, oracleAns.Out[0].(common.Address)
	count := int(countAns.Out[0].(*big.Int).Int64())

	// Batch 2: four reads per reserve, then the prices.
	var reads []Read
	for id := range count {
		rid := big.NewInt(int64(id))
		reads = append(reads,
			Read{spoke, positionsABI, "getUserReserveStatus", []any{rid, user}},
			Read{spoke, positionsABI, "getUserSuppliedAssets", []any{rid, user}},
			Read{spoke, positionsABI, "getReserve", []any{rid}},
			Read{spoke, positionsABI, "getUserPosition", []any{rid, user}},
		)
	}
	priceAt := map[int]int{}
	for _, id := range append(append([]int{}, stockReserveOrder...), usdcReserve) {
		priceAt[id] = len(reads)
		reads = append(reads, Read{oracle, positionsABI, "getReservePrice", []any{big.NewInt(int64(id))}})
	}
	second, err := ReadAll(ctx, r.eth, reads)
	if err != nil {
		return fail(err)
	}
	price := func(id int) (*big.Int, error) {
		i, ok := priceAt[id]
		if !ok {
			return nil, errors.New("no price read for this reserve")
		}
		if second[i].Err != nil {
			return nil, second[i].Err
		}
		return second[i].Out[0].(*big.Int), nil
	}

	// What each reserve needs, as readCollateral decides it; batch 3 reads the collateral factor of each reserve in use.
	slots := make([]reserveSlot, count)
	var factors []Read
	for id := range count {
		s, base := &slots[id], 4*id
		status, supplied, res, pos := second[base], second[base+1], second[base+2], second[base+3]
		if s.err = status.Err; s.err != nil || !status.Out[0].(bool) {
			continue
		}
		if s.err = supplied.Err; s.err != nil {
			continue
		}
		if s.amount = supplied.Out[0].(*big.Int); s.amount.Sign() == 0 {
			continue
		}
		if _, known := reserveSymbols[id]; !known {
			s.err = errors.New("collateral in a reserve this page does not know")
			continue
		}
		if s.err = res.Err; s.err != nil {
			continue
		}
		s.reserve = *abi.ConvertType(res.Out[0], new(reserveData)).(*reserveData)
		if s.err = pos.Err; s.err != nil {
			continue
		}
		s.position = *abi.ConvertType(pos.Out[0], new(userPosition)).(*userPosition)
		s.used, s.factorRead = true, len(factors)
		factors = append(factors, Read{spoke, positionsABI, "getDynamicReserveConfig", []any{big.NewInt(int64(id)), s.position.DynamicConfigKey}})
	}
	third, err := ReadAll(ctx, r.eth, factors)
	var out positionsRead
	for id, s := range slots { // the first error in reserve order, as readPositions gives it
		if s.err != nil {
			return fail(s.err)
		}
		if !s.used {
			continue
		}
		if err != nil {
			return fail(err)
		}
		if third[s.factorRead].Err != nil {
			return fail(third[s.factorRead].Err)
		}
		cfg := *abi.ConvertType(third[s.factorRead].Out[0], new(dynamicConfig)).(*dynamicConfig)
		p, perr := price(id)
		if perr != nil {
			return fail(perr)
		}
		out.collateral = append(out.collateral, health.Collateral{
			Symbol: reserveSymbols[id], Stock: id != usdcReserve, Amount: s.amount, Decimals: s.reserve.Decimals,
			PriceE8: p, FactorBps: cfg.CollateralFactor,
		})
	}

	if debtAns.Err != nil {
		return fail(debtAns.Err)
	}
	if usdcAns.Err != nil {
		return fail(usdcAns.Err)
	}
	usdcData := *abi.ConvertType(usdcAns.Out[0], new(reserveData)).(*reserveData)
	usdcPrice, err := price(usdcReserve)
	if err != nil {
		return fail(err)
	}
	debt := health.Debt{Units: debtAns.Out[0].(*big.Int), Decimals: usdcData.Decimals, PriceE8: usdcPrice}

	out.stockPrices = make([]StockPrice, len(stockReserveOrder))
	for i, id := range stockReserveOrder {
		p, err := price(id)
		if err != nil {
			return positionsRead{}, health.Debt{}, fmt.Errorf("stock prices: %w", err)
		}
		out.stockPrices[i] = StockPrice{Symbol: reserveSymbols[id], PriceE8: p}
	}
	return out, debt, nil
}
