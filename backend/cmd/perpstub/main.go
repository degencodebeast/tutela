// Command perpstub is a local stand-in for the trade.xyz perp price API. It serves one recorded response at
// POST /info, for tests, the verify skill and the page isolation test. It listens on loopback only, on a free port,
// and writes its address to the file named by -addr-file once it is ready. It makes no outside call.
package main

import (
	"flag"
	"log"
	"net"
	"net/http"
	"os"
)

const wantBody = `{"type":"metaAndAssetCtxs","dex":"xyz"}`

func main() {
	fixture := flag.String("fixture", "", "path of the recorded metaAndAssetCtxs response")
	addrFile := flag.String("addr-file", "", "file that receives the listen address")
	flag.Parse()
	if *fixture == "" || *addrFile == "" {
		log.Fatal("-fixture and -addr-file are required")
	}
	body, err := os.ReadFile(*fixture)
	if err != nil {
		log.Fatalf("fixture: %v", err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	if err := os.WriteFile(*addrFile, []byte("http://"+ln.Addr().String()), 0o600); err != nil {
		log.Fatalf("addr file: %v", err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /info", func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, len(wantBody)+1)
		n, _ := r.Body.Read(buf)
		if string(buf[:n]) != wantBody {
			http.Error(w, "unexpected request", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(body)
	})
	log.Fatal((&http.Server{Handler: mux}).Serve(ln))
}
