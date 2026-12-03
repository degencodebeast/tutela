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
