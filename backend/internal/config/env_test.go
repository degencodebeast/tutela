package config_test

import (
	"testing"

	"tutela/backend/internal/config"
)

func TestServerAndKeeperUseSeparateRPCURLs(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_URL", "http://server.invalid")
	t.Setenv("TUTELA_KEEPER_RPC_URL", "http://keeper.invalid")
	t.Setenv("TUTELA_RPC_URL", "http://shared.invalid")
	s, err := config.ServerRPCURL()
	if err != nil || s != "http://server.invalid" {
		t.Fatalf("server url %q, %v", s, err)
	}
	k, err := config.KeeperRPCURL()
	if err != nil || k != "http://keeper.invalid" {
		t.Fatalf("keeper url %q, %v", k, err)
	}
}

func TestNoFallbackToTheOtherURL(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_URL", "")
	t.Setenv("TUTELA_KEEPER_RPC_URL", "http://keeper.invalid")
	t.Setenv("TUTELA_RPC_URL", "http://shared.invalid")
	if _, err := config.ServerRPCURL(); err == nil {
		t.Fatal("server fell back to another URL")
	}
	t.Setenv("TUTELA_SERVER_RPC_URL", "http://server.invalid")
	t.Setenv("TUTELA_KEEPER_RPC_URL", "")
	if _, err := config.KeeperRPCURL(); err == nil {
		t.Fatal("keeper fell back to another URL")
	}
}

func TestAPITokenFromEnvironment(t *testing.T) {
	t.Setenv("TUTELA_API_TOKEN", "live")
	t.Setenv("TUTELA_API_TOKEN_PREVIOUS", "")
	token, previous, err := config.APIToken()
	if err != nil || token != "live" || previous != "" {
		t.Fatalf("%q %q %v", token, previous, err)
	}
	t.Setenv("TUTELA_API_TOKEN_PREVIOUS", "old")
	if token, previous, err = config.APIToken(); err != nil || token != "live" || previous != "old" {
		t.Fatalf("%q %q %v", token, previous, err)
	}
	t.Setenv("TUTELA_API_TOKEN", "")
	if _, _, err := config.APIToken(); err == nil {
		t.Fatal("empty token accepted")
	}
}
