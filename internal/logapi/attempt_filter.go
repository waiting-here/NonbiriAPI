package logapi

import "context"

// Each condition can match a different attempt. Only fixed column names
// enter the statement text. Values always stay bound to placeholders.
type attemptMatch struct {
	column string
	value  any
}

func attemptMatches(ctx context.Context, reader logReadQueryer, filter ListFilter) (string, []any, error) {
	var matches []attemptMatch
	if filter.EndpointKeyID != nil {
		matches = append(matches, attemptMatch{"endpoint_key_id_snapshot", *filter.EndpointKeyID})
	}
	if filter.EndpointBaseURL != nil {
		matches = append(matches, attemptMatch{"canonical_base_url", *filter.EndpointBaseURL})
	}
	if filter.UpstreamModel != nil {
		matches = append(matches, attemptMatch{"upstream_model_id", *filter.UpstreamModel})
	}
	if len(matches) == 0 {
		return "", nil, nil
	}
	first, err := attemptDriver(ctx, reader, matches, filter)
	if err != nil {
		return "", nil, translateReadError(ctx, err)
	}
	var sql string
	args := make([]any, 0, len(matches))
	for i, match := range matches {
		if i == first {
			sql += " AND l.id IN (SELECT request_log_id FROM request_attempts WHERE " + match.column + "=?)"
		} else {
			sql += " AND EXISTS(SELECT 1 FROM request_attempts a WHERE a." + match.column + "=? AND a.request_log_id=l.id)"
		}
		args = append(args, match.value)
	}
	return sql, args, nil
}

// A rare attempt value can drive the lookup through a small set of log IDs.
// For popular values in a short time window, start from the logs and probe
// (value, request_log_id) instead. These bounded index reads select an
// access path only. They never supply the count or limit visible results.
func attemptDriver(ctx context.Context, reader logReadQueryer, matches []attemptMatch, filter ListFilter) (int, error) {
	first := 0
	lo, hi := int64(0), maxUnixSecond+1
	if filter.From != nil {
		lo = *filter.From
	}
	if filter.To != nil {
		hi = *filter.To
	}
	// Probe small ranges first. When the window is wider, spend up to
	// one more bounded probe distinguishing moderately popular values.
	// Favor a time scan when the alternative would materialize and
	// sort IDs for at least a quarter as many attempts.
	const scanRatio = 4
	for _, bound := range []int{4096, 65536} {
		minimum := bound
		for i, match := range matches {
			var n int
			if err := reader.QueryRowContext(ctx, "SELECT count(*) FROM (SELECT 1 FROM request_attempts WHERE "+match.column+"=? LIMIT ?)", match.value, bound).Scan(&n); err != nil {
				return 0, err
			}
			if n < minimum {
				first, minimum = i, n
			}
			if n == 0 {
				return first, nil
			}
		}
		var wide bool
		if err := reader.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM request_logs WHERE started_at>=? AND started_at<? LIMIT 1 OFFSET ?)", lo, hi, scanRatio*minimum).Scan(&wide); err != nil {
			return 0, err
		}
		if !wide {
			return -1, nil
		}
		if minimum < bound {
			return first, nil
		}
	}
	return first, nil
}
