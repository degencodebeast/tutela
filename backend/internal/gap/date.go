package gap

import "time"

func dateOf(unix int64) string { return time.Unix(unix, 0).UTC().Format("2006-01-02") }
