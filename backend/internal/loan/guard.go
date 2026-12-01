package loan

import (
	"context"
	"errors"
	"fmt"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/config"
	"tutela/backend/internal/rpcerr"
)

// RequireGuard fails when the configured guard address has no code. Without it, an eth_call to the guard
// returns success and the protect check would look live.
func RequireGuard(ctx context.Context, eth *ethclient.Client, cfg config.Config) error {
	code, err := eth.CodeAt(ctx, cfg.Guard, nil)
	if err != nil {
		return fmt.Errorf("read guard code: %w", rpcerr.Safe(err))
	}
	if len(code) == 0 {
		return errors.New("guard not deployed (run scripts/deploy-fork.sh)")
	}
	return nil
}
