package keeper

import "testing"

func TestReadEnv_keyFileRequired_lowGasParsed(t *testing.T) {
	vars := map[string]string{}
	get := func(k string) string { return vars[k] }
	if _, err := ReadEnv(get); err == nil {
		t.Error("no key file accepted")
	}
	vars[KeyFileVar] = "/run/secrets/k"
	vars[LowGasVar] = "123456789012"
	vars[AlertURLVar] = "http://alert.invalid/x"
	e, err := ReadEnv(get)
	if err != nil || e.LowGasWei.String() != "123456789012" || e.AlertURL == "" || len(e.Secrets()) != 1 {
		t.Fatalf("%+v %v", e, err)
	}
	vars[LowGasVar] = "0.5 ether"
	if _, err := ReadEnv(get); err == nil {
		t.Error("a bad low-gas value was accepted")
	}
}

func TestReadEnv_waitBlocksAndFeeCap_areSettings(t *testing.T) {
	vars := map[string]string{KeyFileVar: "/k", WaitBlocksVar: "6", MaxCostVar: "25000000000", CallTimeoutVar: "7"}
	e, err := ReadEnv(func(k string) string { return vars[k] })
	if err != nil || e.WaitBlocks != 6 || e.MaxCost.String() != "25000000000" || e.CallTimeout.Seconds() != 7 {
		t.Fatalf("%+v %v", e, err)
	}
	for _, bad := range []struct{ k, v string }{{WaitBlocksVar, "0"}, {WaitBlocksVar, "ten"}, {MaxCostVar, "-1"}, {MaxCostVar, "1 gwei"}, {CallTimeoutVar, "0"}, {CallTimeoutVar, "99999"}} {
		v2 := map[string]string{KeyFileVar: "/k", bad.k: bad.v}
		if _, err := ReadEnv(func(k string) string { return v2[k] }); err == nil {
			t.Errorf("%s=%q accepted", bad.k, bad.v)
		}
	}
}
