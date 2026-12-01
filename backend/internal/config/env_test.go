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

func TestSecretFromEnvironment(t *testing.T) {
	t.Setenv("TUTELA_SECRET_HEADER", "X-Tutela-Secret")
	t.Setenv("TUTELA_SECRET_VALUE", "v")
	name, value, err := config.Secret()
	if err != nil || name != "X-Tutela-Secret" || value != "v" {
		t.Fatalf("%q %q %v", name, value, err)
	}
	t.Setenv("TUTELA_SECRET_VALUE", "")
	if _, _, err := config.Secret(); err == nil {
		t.Fatal("empty secret accepted")
	}
}
