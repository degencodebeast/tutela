// Command perpstub is a local stand-in for the trade.xyz perp price API. It serves one recorded response at
// POST /info, for tests, the verify skill and the page isolation test. It listens on 127.0.0.1 only, on the port it is
// given (8700 to 8799, 8700 plus the fork port number: scripts/page-path.sh derives it), and refuses to start when that
// port is in use. It makes no outside call.
package main

import (
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
)

const (
	wantBody = `{"type":"metaAndAssetCtxs","dex":"xyz"}`
	minPort  = 8700
	maxPort  = 8799
)

// listen binds 127.0.0.1:port. A port outside 8700 to 8799, or one already in use, is an error; the stub never reuses a
// port and never binds another interface.
func listen(port int) (net.Listener, error) {
	if port < minPort || port > maxPort {
		return nil, fmt.Errorf("port %d is outside %d to %d", port, minPort, maxPort)
	}
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return nil, fmt.Errorf("port %d is already in use or cannot be bound: another run owns it, nothing was started", port)
	}
	return ln, nil
}

func handler(body []byte) http.Handler {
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
	return mux
}

func main() {
	fixture := flag.String("fixture", "", "path of the recorded metaAndAssetCtxs response")
	port := flag.Int("port", 0, "port on 127.0.0.1, 8700 to 8799")
	flag.Parse()
	if *fixture == "" {
		log.Fatal("-fixture is required")
	}
	body, err := os.ReadFile(*fixture)
	if err != nil {
		log.Fatalf("fixture: %v", err)
	}
	ln, err := listen(*port)
	if err != nil {
		log.Fatalf("perpstub: %v", err)
	}
	log.Printf("perpstub on %s", ln.Addr())
	err = (&http.Server{Handler: handler(body)}).Serve(ln)
	if !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
