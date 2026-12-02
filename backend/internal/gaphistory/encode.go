package gaphistory

import (
	"bytes"
	"encoding/json"

	"tutela/backend/internal/gap"
)

// Encode writes the result as a small JSON file: the window, the source and the largest move on single lines, one
// line per stock. The same result always gives the same bytes.
func Encode(r gap.Result) ([]byte, error) {
	var b bytes.Buffer
	put := func(key string, v any, last bool) error {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		b.WriteString(`"` + key + `":`)
		b.Write(raw)
		if !last {
			b.WriteString(",\n")
		}
		return nil
	}
	b.WriteString("{\n")
	if err := put("window", r.Window, false); err != nil {
		return nil, err
	}
	if err := put("source", r.Source, false); err != nil {
		return nil, err
	}
	b.WriteString("\"stocks\":[\n")
	for i, s := range r.Stocks {
		raw, err := json.Marshal(s)
		if err != nil {
			return nil, err
		}
		b.Write(raw)
		if i < len(r.Stocks)-1 {
			b.WriteString(",")
		}
		b.WriteString("\n")
	}
	b.WriteString("],\n")
	if err := put("largest", r.Largest, false); err != nil {
		return nil, err
	}
	if err := put("largestFall", r.LargestFall, true); err != nil {
		return nil, err
	}
	b.WriteString("\n}\n")
	return b.Bytes(), nil
}
