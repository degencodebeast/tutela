package keeper

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"
)

// WebhookAlerter posts each alert as JSON {"kind","text","borrower"} to one URL. The URL can hold a secret token,
// so no error or log line ever holds it.
type WebhookAlerter struct {
	url    string
	client *http.Client
}

func NewWebhookAlerter(url string, timeout time.Duration) *WebhookAlerter {
	return &WebhookAlerter{url: url, client: &http.Client{Timeout: timeout}}
}

func (w *WebhookAlerter) Alert(ctx context.Context, a Alert) error {
	body, err := json.Marshal(map[string]string{"kind": a.Kind, "text": a.Text, "borrower": a.Borrower.Hex()})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.url, bytes.NewReader(body))
	if err != nil {
		return errors.New("alert URL is not valid")
	}
	req.Header.Set("Content-Type", "application/json")
	return do(w.client, req, "alert")
}

// HTTPHeartbeat pings the outside monitor with a GET after a healthy cycle.
type HTTPHeartbeat struct {
	url    string
	client *http.Client
}

func NewHTTPHeartbeat(url string, timeout time.Duration) *HTTPHeartbeat {
	return &HTTPHeartbeat{url: url, client: &http.Client{Timeout: timeout}}
}

func (h *HTTPHeartbeat) Beat(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.url, nil)
	if err != nil {
		return errors.New("heartbeat URL is not valid")
	}
	return do(h.client, req, "heartbeat")
}

// do sends the request and reports only what happened, never the URL.
func do(c *http.Client, req *http.Request, what string) error {
	resp, err := c.Do(req)
	if err != nil {
		return fmt.Errorf("%s request failed (no answer)", what)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("%s answered status %d", what, resp.StatusCode)
	}
	return nil
}
