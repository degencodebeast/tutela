package config

import (
	"errors"
	"os"
	"strings"
)

// RPCURL returns the RPC address from TUTELA_RPC_URL. Callers must never print it: it can carry a provider key.
func RPCURL() (string, error) {
	url := os.Getenv("TUTELA_RPC_URL")
	if url == "" {
		return "", errors.New("TUTELA_RPC_URL is not set")
	}
	return url, nil
}

// Root returns the repository root from TUTELA_ROOT, or the working directory.
func Root() string {
	if root := os.Getenv("TUTELA_ROOT"); root != "" {
		return root
	}
	return "."
}

// Scrub removes the RPC address from an error message before it is printed.
func Scrub(err error, rpcURL string) string {
	if rpcURL == "" {
		return err.Error()
	}
	return strings.ReplaceAll(err.Error(), rpcURL, "[rpc]")
}
