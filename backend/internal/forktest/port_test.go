package forktest

import "testing"

// The fork port rule is the same as scripts/fork-port.sh: unset or empty is 8545, otherwise 8545 or 8600 to 8699.
func TestForkRPCFromPort(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"", "http://127.0.0.1:8545", false},
		{"8545", "http://127.0.0.1:8545", false},
		{"8600", "http://127.0.0.1:8600", false},
		{"8699", "http://127.0.0.1:8699", false},
		{"08600", "", true},
		{" 8600", "", true},
		{"8600 ", "", true},
		{"8600\n", "", true},
		{"8546", "", true},
		{"8700", "", true},
		{"+8600", "", true},
		{"0x2198", "", true},
		{"8545@example.invalid", "", true},
		{"a[$(touch /tmp/pwn)]", "", true},
	}
	for _, c := range cases {
		got, err := forkRPCFromPort(c.in)
		if (err != nil) != c.wantErr || got != c.want {
			t.Errorf("forkRPCFromPort(%q) = %q, %v; want %q, error %v", c.in, got, err, c.want, c.wantErr)
		}
	}
}
