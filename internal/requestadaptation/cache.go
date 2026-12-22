package requestadaptation

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

// CacheImpact is an advisory snapshot for a configuration GET. It never goes
// into mutation receipts, exports, dispatch decisions or request logs.
type CacheImpact struct {
	Targets   []CacheTarget `json:"targets"`
	Limited   bool          `json:"limited,omitempty"`
	Truncated bool          `json:"truncated,omitempty"`
}

type CacheTarget struct {
	Model         string          `json:"model,omitempty"`
	Binding       int             `json:"binding"`
	Position      int             `json:"position"`
	UpstreamModel string          `json:"upstream_model"`
	Connector     string          `json:"connector"`
	Mapping       string          `json:"mapping"`
	Related       CachePartitions `json:"related"`
}

// CachePartitions describes only the adjacent layer of the inheritance pair.
// Names, values, masks and paths of other settings are never projected here.
type CachePartitions struct {
	DefaultsMode  Mode `json:"defaults_mode"`
	ForcedMode    Mode `json:"forced_mode"`
	NativeMode    Mode `json:"native_mode"`
	HasDefault    bool `json:"has_default"`
	HasForced     bool `json:"has_forced"`
	HasNative     bool `json:"has_native"`
	OtherDefaults int  `json:"other_defaults"`
	Excluded      bool `json:"excluded"`
}

func cachePartitions(p Projection) CachePartitions {
	c := CachePartitions{DefaultsMode: p.BodyDefaults.Mode, ForcedMode: p.BodyForced.Mode, NativeMode: p.NativeExtensionPaths.Mode}
	for name := range p.BodyDefaults.Values {
		if rootOf(name) == "cache_control" {
			c.HasDefault = true
		} else {
			c.OtherDefaults++
		}
	}
	for name := range p.BodyForced.Values {
		if rootOf(name) == "cache_control" {
			c.HasForced = true
		}
	}
	for _, name := range p.NativeExtensionPaths.Values {
		if rootOf(name) == "cache_control" {
			c.HasNative = true
		}
	}
	for _, name := range p.ExcludedRequestFields {
		if name == "cache_control" {
			c.Excluded = true
		}
	}
	return c
}

// ReadCachePartitionsTx receives only IDs already authorized in this same
// read transaction. The value-free projection is committed with each change.
// A damaged or unavailable preview must not prevent clearing a broken rule.
func ReadCachePartitionsTx(ctx context.Context, tx *sql.Tx, scope Scope, ids []int64) (map[int64]CachePartitions, error) {
	column := refColumn(scope)
	if tx == nil || column == "" || len(ids) > 512 {
		return nil, ErrInvalid
	}
	out := make(map[int64]CachePartitions, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	empty := cachePartitions((Snapshot{Document: Empty(scope)}).Projection())
	args := []any{scope}
	for _, id := range ids {
		if id <= 0 {
			return nil, ErrInvalid
		}
		if _, exists := out[id]; exists {
			continue
		}
		out[id] = empty
		args = append(args, id)
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+column+",structure_json FROM request_adaptations WHERE scope=? AND "+column+" IN ("+strings.TrimSuffix(strings.Repeat("?,", len(out)), ",")+")", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		var p Projection
		if len(raw) > MaxConfigurationBytes || json.Unmarshal(raw, &p) != nil {
			return nil, ErrInvalid
		}
		for _, mode := range []Mode{p.BodyDefaults.Mode, p.BodyForced.Mode, p.NativeExtensionPaths.Mode} {
			if mode != ModeInherit && mode != ModeReplace {
				return nil, ErrInvalid
			}
		}
		out[id] = cachePartitions(p)
	}
	return out, rows.Err()
}
