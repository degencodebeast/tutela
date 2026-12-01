// Package rpcerr makes RPC errors safe to print. Transport errors from the RPC client carry the RPC
// address (the URL, or the bare host in a DNS failure), and that address can carry a provider key.
package rpcerr

import (
	"errors"
	"net"
	"net/url"
)

// Safe returns err unchanged unless it comes from the RPC transport. A transport error becomes a fixed
// text that names only the operation, never the address.
func Safe(err error) error {
	if err == nil {
		return nil
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return errors.New("rpc transport error: " + urlErr.Op)
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return errors.New("rpc transport error: network")
	}
	return err
}
