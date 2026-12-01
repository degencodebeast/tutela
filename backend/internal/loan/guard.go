package loan

import (
	"context"
	"errors"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/config"
)

// RequireGuard fails when the configured guard address has no code.
func RequireGuard(ctx context.Context, eth *ethclient.Client, cfg config.Config) error {
	return errors.New("not implemented")
}
