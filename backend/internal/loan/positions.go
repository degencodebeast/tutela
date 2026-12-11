package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sync"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/health"
	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/rpcerr"
)

// USDCReserve is the borrowed reserve; other reserves are collateral (spec 4.1). Stock tokens have 8 decimals.
const USDCReserve = 7

const usdcReserve = USDCReserve

// reserveSymbols are the reserve ids on the Coinbase Stocks spoke (spec 4.1).
var reserveSymbols = map[int]string{0: "AAPLc", 1: "AMZNc", 2: "GOOGLc", 3: "METAc", 4: "MSFTc", 5: "NVDAc", 6: "TSLAc", 7: "USDC", 8: "SPCXc"}

const positionsABIJSON = `[
 {"type":"function","name":"ORACLE","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"getReserveCount","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint256"}]},
 {"type":"function","name":"getReserve","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],
  "outputs":[{"name":"","type":"tuple","components":[
   {"name":"underlying","type":"address"},{"name":"hub","type":"address"},{"name":"assetId","type":"uint16"},
   {"name":"decimals","type":"uint8"},{"name":"collateralRisk","type":"uint24"},{"name":"flags","type":"uint8"},
   {"name":"dynamicConfigKey","type":"uint32"}]}]},
 {"type":"function","name":"getDynamicReserveConfig","stateMutability":"view",
  "inputs":[{"name":"reserveId","type":"uint256"},{"name":"key","type":"uint32"}],
  "outputs":[{"name":"","type":"tuple","components":[
   {"name":"collateralFactor","type":"uint16"},{"name":"maxLiquidationBonus","type":"uint32"},{"name":"liquidationFee","type":"uint16"}]}]},
 {"type":"function","name":"getUserPosition","stateMutability":"view",
  "inputs":[{"name":"reserveId","type":"uint256"},{"name":"user","type":"address"}],
  "outputs":[{"name":"","type":"tuple","components":[
   {"name":"drawnShares","type":"uint120"},{"name":"premiumShares","type":"uint120"},{"name":"premiumOffsetRay","type":"int200"},
   {"name":"suppliedShares","type":"uint120"},{"name":"dynamicConfigKey","type":"uint32"}]}]},
 {"type":"function","name":"getUserReserveStatus","stateMutability":"view",
  "inputs":[{"name":"reserveId","type":"uint256"},{"name":"user","type":"address"}],
  "outputs":[{"name":"usingAsCollateral","type":"bool"},{"name":"borrowing","type":"bool"}]},
 {"type":"function","name":"getUserSuppliedAssets","stateMutability":"view",
  "inputs":[{"name":"reserveId","type":"uint256"},{"name":"user","type":"address"}],"outputs":[{"name":"","type":"uint256"}]},
 {"type":"function","name":"getUserTotalDebt","stateMutability":"view",
  "inputs":[{"name":"reserveId","type":"uint256"},{"name":"user","type":"address"}],"outputs":[{"name":"","type":"uint256"}]},
 {"type":"function","name":"getReservePrice","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"uint256"}]}]`

var positionsABI = mustABI(positionsABIJSON)

type reserveData struct {
	Underlying       common.Address
	Hub              common.Address
	AssetId          uint16
	Decimals         uint8
	CollateralRisk   *big.Int
	Flags            uint8
	DynamicConfigKey uint32
}

type dynamicConfig struct {
	CollateralFactor    uint16
	MaxLiquidationBonus uint32
	LiquidationFee      uint16
}

type userPosition struct {
	DrawnShares      *big.Int
	PremiumShares    *big.Int
	PremiumOffsetRay *big.Int
	SuppliedShares   *big.Int
	DynamicConfigKey uint32
}

// HealthView is what the health page shows for one address. Aave's own health factor is shown; the liquidation
// prices and the margin line come from the reads in Result.
type HealthView struct {
	HasLoan      bool
	HealthFactor *big.Int // WAD
	Result       health.Result
}

// ReadHealth reads the loan's collateral, debt, prices and collateral factors live from the spoke and its
// oracle. Nothing is cached. Errors never contain the RPC address.
func (r *Reader) ReadHealth(ctx context.Context, borrower common.Address) (HealthView, error) {
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return HealthView{}, fmt.Errorf("spoke read: %w", rpcerr.Safe(err))
	}
	if data.BorrowCount.Sign() == 0 {
		return HealthView{}, nil
	}
	collateral, debt, err := readPositions(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return HealthView{}, fmt.Errorf("positions: %w", rpcerr.Safe(err))
	}
	return HealthView{HasLoan: true, HealthFactor: data.HealthFactor, Result: health.Compute(collateral, debt)}, nil
}

func call(ctx context.Context, eth *ethclient.Client, to common.Address, method string, args ...any) ([]any, error) {
	input, err := positionsABI.Pack(method, args...)
	if err != nil {
		return nil, err
	}
	out, err := eth.CallContract(ctx, ethereum.CallMsg{To: &to, Data: input}, nil)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	return positionsABI.Unpack(method, out)
}

func readPositions(ctx context.Context, eth *ethclient.Client, spoke, user common.Address) ([]health.Collateral, health.Debt, error) {
	oracleOut, err := call(ctx, eth, spoke, "ORACLE")
	if err != nil {
		return nil, health.Debt{}, err
	}
	oracle := oracleOut[0].(common.Address)
	countOut, err := call(ctx, eth, spoke, "getReserveCount")
	if err != nil {
		return nil, health.Debt{}, err
	}
	count := int(countOut[0].(*big.Int).Int64())

	type slot struct {
		c   *health.Collateral
		err error
	}
	slots := make([]slot, count)
	var wg sync.WaitGroup
	for id := range count {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots[id].c, slots[id].err = readCollateral(ctx, eth, spoke, oracle, id, user)
		}()
	}
	wg.Wait()
	var collateral []health.Collateral
	for _, s := range slots {
		if s.err != nil {
			return nil, health.Debt{}, s.err
		}
		if s.c != nil {
			collateral = append(collateral, *s.c)
		}
	}

	debtOut, err := call(ctx, eth, spoke, "getUserTotalDebt", big.NewInt(usdcReserve), user)
	if err != nil {
		return nil, health.Debt{}, err
	}
	usdcReserveData, err := readReserve(ctx, eth, spoke, usdcReserve)
	if err != nil {
		return nil, health.Debt{}, err
	}
	price, err := readPrice(ctx, eth, oracle, usdcReserve)
	if err != nil {
		return nil, health.Debt{}, err
	}
	return collateral, health.Debt{Units: debtOut[0].(*big.Int), Decimals: usdcReserveData.Decimals, PriceE8: price}, nil
}

// readCollateral returns nil when the reserve is not collateral of this user or has nothing supplied.
func readCollateral(ctx context.Context, eth *ethclient.Client, spoke, oracle common.Address, id int, user common.Address) (*health.Collateral, error) {
	symbol, known := reserveSymbols[id]
	rid := big.NewInt(int64(id))
	status, err := call(ctx, eth, spoke, "getUserReserveStatus", rid, user)
	if err != nil {
		return nil, err
	}
	if !status[0].(bool) {
		return nil, nil
	}
	supplied, err := call(ctx, eth, spoke, "getUserSuppliedAssets", rid, user)
	if err != nil {
		return nil, err
	}
	amount := supplied[0].(*big.Int)
	if amount.Sign() == 0 {
		return nil, nil
	}
	if !known {
		return nil, errors.New("collateral in a reserve this page does not know")
	}
	res, err := readReserve(ctx, eth, spoke, id)
	if err != nil {
		return nil, err
	}
	posOut, err := call(ctx, eth, spoke, "getUserPosition", rid, user)
	if err != nil {
		return nil, err
	}
	pos := *abi.ConvertType(posOut[0], new(userPosition)).(*userPosition)
	cfgOut, err := call(ctx, eth, spoke, "getDynamicReserveConfig", rid, pos.DynamicConfigKey)
	if err != nil {
		return nil, err
	}
	cfg := *abi.ConvertType(cfgOut[0], new(dynamicConfig)).(*dynamicConfig)
	price, err := readPrice(ctx, eth, oracle, id)
	if err != nil {
		return nil, err
	}
	return &health.Collateral{
		Symbol: symbol, Stock: id != usdcReserve, Amount: amount, Decimals: res.Decimals,
		PriceE8: price, FactorBps: cfg.CollateralFactor,
	}, nil
}

func readReserve(ctx context.Context, eth *ethclient.Client, spoke common.Address, id int) (reserveData, error) {
	out, err := call(ctx, eth, spoke, "getReserve", big.NewInt(int64(id)))
	if err != nil {
		return reserveData{}, err
	}
	return *abi.ConvertType(out[0], new(reserveData)).(*reserveData), nil
}

func readPrice(ctx context.Context, eth *ethclient.Client, oracle common.Address, id int) (*big.Int, error) {
	out, err := call(ctx, eth, oracle, "getReservePrice", big.NewInt(int64(id)))
	if err != nil {
		return nil, err
	}
	return out[0].(*big.Int), nil
}

// ReserveSymbol is the symbol of a reserve id on the Coinbase Stocks spoke, or "" when the id is unknown.
func ReserveSymbol(id int) string { return reserveSymbols[id] }

// Inputs are one loan's reads: the spoke's health factor, the collateral and the debt, with Aave's own prices.
type Inputs struct {
	HasLoan      bool
	HealthFactor *big.Int // WAD
	Collateral   []health.Collateral
	Debt         health.Debt
	// StockPrices are Aave's prices of all the stock reserves, held or not, in a fixed order.
	StockPrices []StockPrice
}

// StockPrice is Aave's USD price of one stock reserve with 8 decimals.
type StockPrice struct {
	Symbol  string
	PriceE8 *big.Int
}

// stockReserveOrder is the order the page lists the stocks in: the reserve ids of every stock on the spoke (not USDC).
var stockReserveOrder = []int{0, 1, 2, 3, 4, 5, 6, 8}

// ReadInputs reads the loan's collateral, debt and prices live, as ReadHealth does, without computing a view.
func (r *Reader) ReadInputs(ctx context.Context, borrower common.Address) (Inputs, error) {
	ctx = nodeguard.WithPreview(ctx) // the weekend line and the estimate: previews, no transaction depends on them
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return Inputs{}, fmt.Errorf("spoke read: %w", rpcerr.Safe(err))
	}
	if data.BorrowCount.Sign() == 0 {
		return Inputs{}, nil
	}
	collateral, debt, err := readPositions(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return Inputs{}, fmt.Errorf("positions: %w", rpcerr.Safe(err))
	}
	prices, err := r.readStockPrices(ctx)
	if err != nil {
		return Inputs{}, fmt.Errorf("stock prices: %w", rpcerr.Safe(err))
	}
	return Inputs{HasLoan: true, HealthFactor: data.HealthFactor, Collateral: collateral, Debt: debt, StockPrices: prices}, nil
}

func (r *Reader) readStockPrices(ctx context.Context) ([]StockPrice, error) {
	oracleOut, err := call(ctx, r.eth, r.cfg.Spoke, "ORACLE")
	if err != nil {
		return nil, err
	}
	oracle := oracleOut[0].(common.Address)
	out := make([]StockPrice, len(stockReserveOrder))
	errs := make([]error, len(stockReserveOrder))
	var wg sync.WaitGroup
	for i, id := range stockReserveOrder {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var price *big.Int
			price, errs[i] = readPrice(ctx, r.eth, oracle, id)
			out[i] = StockPrice{Symbol: reserveSymbols[id], PriceE8: price}
		}()
	}
	wg.Wait()
	for _, e := range errs {
		if e != nil {
			return nil, e
		}
	}
	return out, nil
}
