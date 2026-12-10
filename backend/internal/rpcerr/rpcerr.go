// Package rpcerr makes RPC errors safe to print. Errors from the RPC client or the node can carry an RPC
// address with a provider key: the client's URL in a transport error, the bare host in a DNS failure, or
// an Anvil fork's upstream URL in a JSON-RPC error message. Safe fails closed: its result never holds text
// from the client or the node.
package rpcerr

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"

	"github.com/ethereum/go-ethereum/rpc"
)

// safeError is a message that this package wrote itself.
type safeError struct{ msg string }

func (e *safeError) Error() string { return e.msg }

// Safe replaces an error from the RPC client or node with a fixed text that names only its kind. Pass it
// every error that an RPC call returns, before the error is wrapped, logged or printed. It is idempotent.
func Safe(err error) error {
	if err == nil {
		return nil
	}
	var done *safeError
	if errors.As(err, &done) {
		return done
	}
	// A provider's HTTP refusal keeps its status number and nothing else (no status text, body or URL).
	var httpErr rpc.HTTPError
	if errors.As(err, &httpErr) {
		return &safeError{fmt.Sprintf("rpc http error: status %d", httpErr.StatusCode)}
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		msg := "rpc transport error: " + urlErr.Op
		switch {
		case errors.Is(urlErr.Err, context.Canceled):
			msg += " (request canceled)"
		case errors.Is(urlErr.Err, context.DeadlineExceeded):
			msg += " (deadline exceeded)"
		}
		return &safeError{msg}
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return &safeError{"rpc transport error: network"}
	}
	var rpcErr rpc.Error
	if errors.As(err, &rpcErr) {
		return &safeError{fmt.Sprintf("rpc node error: code %d", rpcErr.ErrorCode())}
	}
	return &safeError{"rpc error"}
}
