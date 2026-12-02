package config

import (
	"errors"
	"os"
)

func requiredEnv(name string) (string, error) {
	v := os.Getenv(name)
	if v == "" {
		return "", errors.New(name + " is not set")
	}
	return v, nil
}

// RPCURL returns the RPC address from TUTELA_RPC_URL, for tools that run only on the local fork.
// Callers must never print it: it can carry a provider key.
func RPCURL() (string, error) { return requiredEnv("TUTELA_RPC_URL") }

// ServerRPCURL returns the API server's RPC address from TUTELA_SERVER_RPC_URL. It never falls back to the keeper's.
func ServerRPCURL() (string, error) { return requiredEnv("TUTELA_SERVER_RPC_URL") }

// KeeperRPCURL returns the keeper's RPC address from TUTELA_KEEPER_RPC_URL. It never falls back to the server's.
func KeeperRPCURL() (string, error) { return requiredEnv("TUTELA_KEEPER_RPC_URL") }

// APIToken returns the bearer token the page server sends (TUTELA_API_TOKEN) and the optional previous one
// (TUTELA_API_TOKEN_PREVIOUS, set only while the token rotates; empty when unset). Never print either value.
func APIToken() (token, previous string, err error) {
	if token, err = requiredEnv("TUTELA_API_TOKEN"); err != nil {
		return "", "", err
	}
	return token, os.Getenv("TUTELA_API_TOKEN_PREVIOUS"), nil
}

// Root returns the repository root from TUTELA_ROOT, or the working directory.
func Root() string {
	if root := os.Getenv("TUTELA_ROOT"); root != "" {
		return root
	}
	return "."
}
