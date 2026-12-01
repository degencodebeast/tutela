package redact

import "io"

func Writer(w io.Writer, rpcURL string) io.Writer { return w }
