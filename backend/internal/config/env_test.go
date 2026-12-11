package config_test

import (
	"strings"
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

// TUTELA_SERVER_RPC_URL takes an ordered list; with one address it is what it always was.
func TestServerRPCURLs_oneAddressIsUnchanged_andAListKeepsItsOrder(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_URL", "https://one.invalid/v2/K1")
	got, err := config.ServerRPCURLs()
	if err != nil || len(got) != 1 || got[0] != "https://one.invalid/v2/K1" {
		t.Fatalf("one address: %v, %v", got, err)
	}
	first, err := config.ServerRPCURL()
	if err != nil || first != "https://one.invalid/v2/K1" {
		t.Fatalf("ServerRPCURL with one address: %q, %v", first, err)
	}
	t.Setenv("TUTELA_SERVER_RPC_URL", " https://one.invalid/v2/K1 ,\nhttps://two.invalid/v2/K2,, https://three.invalid/K3 ")
	got, err = config.ServerRPCURLs()
	want := []string{"https://one.invalid/v2/K1", "https://two.invalid/v2/K2", "https://three.invalid/K3"}
	if err != nil || len(got) != 3 || got[0] != want[0] || got[1] != want[1] || got[2] != want[2] {
		t.Fatalf("a list: %v, %v", got, err)
	}
	if first, _ = config.ServerRPCURL(); first != want[0] {
		t.Errorf("ServerRPCURL is the first of the list: %q", first)
	}
}

func TestServerRPCURLs_anEmptyListOrABadAddress_isAnErrorThatNeverPrintsAnAddress(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_URL", " , ")
	if _, err := config.ServerRPCURLs(); err == nil {
		t.Fatal("an empty list must fail")
	}
	t.Setenv("TUTELA_SERVER_RPC_URL", "https://ok.invalid/v2/K1,not a url SECRETKEY")
	_, err := config.ServerRPCURLs()
	if err == nil {
		t.Fatal("a bad address must fail")
	}
	if strings.Contains(err.Error(), "SECRETKEY") || strings.Contains(err.Error(), "ok.invalid") {
		t.Errorf("the error prints an address: %v", err)
	}
}

func TestServerRPCRates_absentIs8ForEveryNode_neverUnlimited(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", "")
	got, err := config.ServerRPCRates(3)
	if err != nil || len(got) != 3 || got[0] != 8 || got[1] != 8 || got[2] != 8 {
		t.Fatalf("absent: %v, %v, want 8 for each of 3 nodes", got, err)
	}
}

func TestServerRPCRates_oneValueIsForAllNodes_aListIsByPosition(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", "5.5")
	got, err := config.ServerRPCRates(2)
	if err != nil || len(got) != 2 || got[0] != 5.5 || got[1] != 5.5 {
		t.Fatalf("one value: %v, %v", got, err)
	}
	t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", " 10 , 15 ")
	got, err = config.ServerRPCRates(2)
	if err != nil || got[0] != 10 || got[1] != 15 {
		t.Fatalf("list: %v, %v", got, err)
	}
}

func TestServerRPCRates_aBadValueIsRefused_withoutEchoingIt(t *testing.T) {
	for _, bad := range []string{"0", "-3", "abc", "NaN", "Inf", "100000", "1e9", "10,", ",10", "10,,15", "10,x", "10,15,20"} {
		t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", bad)
		_, err := config.ServerRPCRates(2)
		if err == nil {
			t.Errorf("%q must be refused: a rate of zero or no limit is never accepted, and a list must have one value or one per node", bad)
		} else if len(bad) > 2 && strings.Contains(err.Error(), bad) {
			t.Errorf("the error echoes %q: %v", bad, err)
		}
	}
}
