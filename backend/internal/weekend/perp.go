package weekend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// DefaultPerpURL is the one fixed base URL of the perp price source (the Hyperliquid public info API). It is the
// only value that production uses. Only a fork-mode server may take another one (PerpURL), for the local stub.
const DefaultPerpURL = "https://api.hyperliquid.xyz"

const (
	perpCacheTTL    = 30 * time.Second // the API allows about 60 of these calls a minute per IP
	perpCallTimeout = 5 * time.Second
	perpMaxBody     = 1 << 20
	perpPrefix      = "xyz:"
	perpRequestBody = `{"type":"metaAndAssetCtxs","dex":"xyz"}`
)

// PerpURL picks the perp API base URL. A mainnet server always uses DefaultPerpURL; a fork-mode server may use the
// override, which tests, the verify skill and the page isolation test point at a local stub.
func PerpURL(fork bool, override string) string {
	if fork && override != "" {
		return override
	}
	return DefaultPerpURL
}

// PerpClient reads the trade.xyz perp mark prices. One answer is cached for 30 seconds, so the page never calls the
// API from a browser and many page loads make one call.
type PerpClient struct {
	baseURL string
	http    *http.Client // its Timeout is perpCallTimeout
	now     func() time.Time

	mu      sync.Mutex
	cached  map[string]*big.Rat
	fetched time.Time
}

func NewPerpClient(baseURL string) *PerpClient {
	return &PerpClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		http: &http.Client{
			Timeout:       perpCallTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now: time.Now,
	}
}

// Marks returns markPx per stock symbol without the dex prefix ("NVDA"). A stock the API lacks, or with a null or
// not positive markPx, is missing from the map. An error means the call failed; the caller falls back per stock.
func (c *PerpClient) Marks(ctx context.Context) (map[string]Quote, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cached == nil || c.now().Sub(c.fetched) >= perpCacheTTL {
		marks, err := c.fetch(ctx)
		if err != nil {
			c.cached = nil
			return nil, err
		}
		c.cached, c.fetched = marks, c.now()
	}
	// The API gives no update time, so the age of a mark is the time since it was fetched (at most the cache time).
	age := c.now().Sub(c.fetched)
	out := make(map[string]Quote, len(c.cached))
	for sym, price := range c.cached {
		out[sym] = Quote{Price: price, Age: age}
	}
	return out, nil
}

type perpMeta struct {
	Universe []struct {
		Name string `json:"name"`
	} `json:"universe"`
}

type perpCtx struct {
	MarkPx *string `json:"markPx"`
}

func (c *PerpClient) fetch(ctx context.Context) (map[string]*big.Rat, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/info", bytes.NewReader([]byte(perpRequestBody)))
	if err != nil {
		return nil, errors.New("perp request")
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return nil, errors.New("perp call failed")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("perp call status %d", res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, perpMaxBody))
	if err != nil {
		return nil, errors.New("perp read failed")
	}
	var pair []json.RawMessage
	if err := json.Unmarshal(raw, &pair); err != nil || len(pair) != 2 {
		return nil, errors.New("perp answer has the wrong shape")
	}
	var meta perpMeta
	var ctxs []perpCtx
	if json.Unmarshal(pair[0], &meta) != nil || json.Unmarshal(pair[1], &ctxs) != nil || len(meta.Universe) != len(ctxs) {
		return nil, errors.New("perp answer has the wrong shape")
	}
	marks := map[string]*big.Rat{}
	for i, u := range meta.Universe { // matched by index, as the API defines
		sym, ok := strings.CutPrefix(u.Name, perpPrefix)
		if !ok || ctxs[i].MarkPx == nil {
			continue
		}
		price, ok := parsePrice(*ctxs[i].MarkPx)
		if !ok {
			continue
		}
		marks[sym] = price
	}
	return marks, nil
}

var plainDecimal = regexp.MustCompile(`^[0-9]{1,18}(\.[0-9]{1,18})?$`)

// parsePrice accepts only a plain positive decimal, so an exponent or a huge string never reaches big.Rat.
func parsePrice(s string) (*big.Rat, bool) {
	if !plainDecimal.MatchString(s) {
		return nil, false
	}
	price, ok := new(big.Rat).SetString(s)
	return price, ok && price.Sign() > 0
}
