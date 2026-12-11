package config

import (
	"errors"
	"math"
	"net/url"
	"os"
	"strconv"
	"strings"
	"unicode"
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
func ServerRPCURL() (string, error) {
	all, err := ServerRPCURLs()
	if err != nil {
		return "", err
	}
	return all[0], nil
}

// ServerRPCURLs returns the API server's nodes from TUTELA_SERVER_RPC_URL: one address, or an ordered list separated by commas or white space. With one
// address it is what it always was. An error never prints an address: it can carry a provider key.
func ServerRPCURLs() ([]string, error) {
	raw, err := requiredEnv("TUTELA_SERVER_RPC_URL")
	if err != nil {
		return nil, err
	}
	items := strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || unicode.IsSpace(r) })
	if len(items) == 0 {
		return nil, errors.New("TUTELA_SERVER_RPC_URL has no address")
	}
	for i, item := range items {
		u, err := url.Parse(item)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return nil, errors.New("TUTELA_SERVER_RPC_URL item " + strconv.Itoa(i+1) + " is not an http or https address")
		}
	}
	return items, nil
}

// DefaultServerRPCMaxRPS is the outgoing pace of the server to each node, in requests a second, when TUTELA_SERVER_RPC_MAX_RPS is not set. It is never unlimited.
const DefaultServerRPCMaxRPS = 8

// MaxServerRPCMaxRPS is the largest value TUTELA_SERVER_RPC_MAX_RPS may have: a bigger one is a mistake, not a pace.
const MaxServerRPCMaxRPS = 1000

// ServerRPCRates returns the pace of each of the server's nodes from TUTELA_SERVER_RPC_MAX_RPS: absent gives 8 a second for every node; one value applies to
// every node; a list such as "10,15" is by place in TUTELA_SERVER_RPC_URL and must have one value per node. Each value is a number above 0 and at most 1000.
// An error never holds the value.
func ServerRPCRates(nodes int) ([]float64, error) {
	raw := strings.TrimSpace(os.Getenv("TUTELA_SERVER_RPC_MAX_RPS"))
	out := make([]float64, nodes)
	if raw == "" {
		for i := range out {
			out[i] = DefaultServerRPCMaxRPS
		}
		return out, nil
	}
	items := strings.Split(raw, ",")
	var values []float64
	for _, item := range items {
		v, err := strconv.ParseFloat(strings.TrimSpace(item), 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 || v > MaxServerRPCMaxRPS {
			return nil, errors.New("TUTELA_SERVER_RPC_MAX_RPS must be numbers above 0 and at most 1000, separated by commas")
		}
		values = append(values, v)
	}
	if len(values) != 1 && len(values) != nodes {
		return nil, errors.New("TUTELA_SERVER_RPC_MAX_RPS must have one value, or one value for each node of TUTELA_SERVER_RPC_URL")
	}
	for i := range out {
		out[i] = values[0]
		if len(values) > 1 {
			out[i] = values[i]
		}
	}
	return out, nil
}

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
