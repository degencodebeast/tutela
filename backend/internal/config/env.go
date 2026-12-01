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

// Secret returns the shared secret header name and value from TUTELA_SECRET_HEADER and TUTELA_SECRET_VALUE. Never print the value.
func Secret() (name, value string, err error) {
	if name, err = requiredEnv("TUTELA_SECRET_HEADER"); err != nil {
		return "", "", err
	}
	if value, err = requiredEnv("TUTELA_SECRET_VALUE"); err != nil {
		return "", "", err
	}
	return name, value, nil
}

// Root returns the repository root from TUTELA_ROOT, or the working directory.
func Root() string {
	if root := os.Getenv("TUTELA_ROOT"); root != "" {
		return root
	}
	return "."
}
