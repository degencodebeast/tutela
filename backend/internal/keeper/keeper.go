// Package keeper is the walking-skeleton keeper stub: it calls protect once for one loan on the fork.
// The real keeper (watch, simulate, send, alert) replaces it.
package keeper

import (
	"context"
	"errors"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/loan"
)

// Result is either a sent protect (TxHash) or the reason the simulated call would revert.
type Result struct {
	TxHash       common.Hash
	RevertReason string
}

// ProtectOnce simulates protect for the borrower and sends it only if the simulation passes.
func ProtectOnce(ctx context.Context, client *rpc.Client, cfg config.Config, borrower common.Address) (Result, error) {
	if cfg.Mode != config.ModeFork {
		return Result{}, errors.New("the keeper stub runs only in fork mode")
	}
	reason, err := loan.SimulateProtect(ctx, ethclient.NewClient(client), cfg, fork.KeeperAccount, borrower)
	if err != nil {
		return Result{}, err
	}
	if reason != "" {
		return Result{RevertReason: reason}, nil
	}
	data, err := cfg.GuardABI.Pack("protect", borrower, false)
	if err != nil {
		return Result{}, err
	}
	hash, err := fork.Send(ctx, client, fork.KeeperAccount, cfg.Guard, data)
	if err != nil {
		return Result{}, err
	}
	return Result{TxHash: hash}, nil
}
