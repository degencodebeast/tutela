// Command perpstub is a local stand-in for the trade.xyz perp price API. It serves one recorded response at
// POST /info, for tests, the verify skill and the page isolation test. It listens on 127.0.0.1 only, on the port it is
// given (8700 to 8799, 8700 plus the fork port number: scripts/page-path.sh derives it), and refuses to start when that
// port is in use. It makes no outside call.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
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
	return bind(fmt.Sprintf("127.0.0.1:%d", port))
}

// bind listens on a loopback address and says plainly when the port is taken. A test gives it a port of its own.
func bind(addr string) (net.Listener, error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("%s is already in use or cannot be bound: another run owns it, nothing was started", addr)
	}
	return ln, nil
}

// without removes the named stocks ("NVDA,TSLA") from the recorded answer, so a run can show a stock the perp API lacks.
// The universe and the contexts are matched by index, so both lose the same entries.
func without(body []byte, omit string) ([]byte, error) {
	if omit == "" {
		return body, nil
	}
	drop := map[string]bool{}
	for _, sym := range strings.Split(omit, ",") {
		drop["xyz:"+strings.TrimSpace(sym)] = true
	}
	var pair []json.RawMessage
	if err := json.Unmarshal(body, &pair); err != nil || len(pair) != 2 {
		return nil, errors.New("fixture has the wrong shape")
	}
	var meta map[string]json.RawMessage
	var universe []json.RawMessage
	var ctxs []json.RawMessage
	if json.Unmarshal(pair[0], &meta) != nil || json.Unmarshal(meta["universe"], &universe) != nil || json.Unmarshal(pair[1], &ctxs) != nil || len(universe) != len(ctxs) {
		return nil, errors.New("fixture has the wrong shape")
	}
	var keepUniverse, keepCtxs []json.RawMessage
	for i, u := range universe {
		var name struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(u, &name); err != nil {
			return nil, err
		}
		if !drop[name.Name] {
			keepUniverse, keepCtxs = append(keepUniverse, u), append(keepCtxs, ctxs[i])
		}
	}
	meta["universe"], _ = json.Marshal(keepUniverse)
	m0, _ := json.Marshal(meta)
	m1, _ := json.Marshal(keepCtxs)
	return json.Marshal([]json.RawMessage{m0, m1})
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
	omit := flag.String("omit", "", "stocks to leave out of the answer, for example NVDA,TSLA")
	flag.Parse()
	if *fixture == "" {
		log.Fatal("-fixture is required")
	}
	body, err := os.ReadFile(*fixture)
	if err != nil {
		log.Fatalf("fixture: %v", err)
	}
	if body, err = without(body, *omit); err != nil {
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
