//go:build tools

// Package deps pins the go-ethereum packages the keeper and server use, so
// `go mod tidy` keeps them and their modules are in the local cache before the
// build. Ticket 01 may delete this file once real code imports them.
package deps

import (
	_ "github.com/ethereum/go-ethereum/accounts/abi"
	_ "github.com/ethereum/go-ethereum/accounts/abi/bind/v2"
	_ "github.com/ethereum/go-ethereum/common"
	_ "github.com/ethereum/go-ethereum/core/types"
	_ "github.com/ethereum/go-ethereum/crypto"
	_ "github.com/ethereum/go-ethereum/ethclient"
	_ "github.com/ethereum/go-ethereum/rpc"
)
