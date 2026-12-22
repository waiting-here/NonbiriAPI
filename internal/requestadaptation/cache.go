package requestadaptation

import (
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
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
	EndpointID      string          `json:"endpoint_id,omitempty"`
	EndpointDefault string          `json:"endpoint_default,omitempty"`
	Model           string          `json:"model,omitempty"`
	Binding         int             `json:"binding"`
	Position        int             `json:"position"`
	UpstreamModel   string          `json:"upstream_model"`
	Connector       string          `json:"connector"`
	Mapping         string          `json:"mapping"`
	Related         CachePartitions `json:"related"`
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
	hiddenDefault bool
}

func cachePartitions(p Projection) CachePartitions {
	c := CachePartitions{DefaultsMode: p.BodyDefaults.Mode, ForcedMode: p.BodyForced.Mode, NativeMode: p.NativeExtensionPaths.Mode}
	for name, entry := range p.BodyDefaults.Values {
		if rootOf(name) == "cache_control" {
			c.HasDefault = true
			c.hiddenDefault = c.hiddenDefault || len(entry.SensitivePaths) > 0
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

// EndpointCacheReaderTx captures only the caller's referenced endpoint
// defaults in the same snapshot as the model. Call the returned function
// after committing to keep opening settings off the read connection.
func (s *Store) EndpointCacheReaderTx(ctx context.Context, tx *sql.Tx, owner int64, impact *CacheImpact) func() {
	if s == nil || tx == nil || owner <= 0 || impact == nil || len(impact.Targets) > 512 {
		return nil
	}
	targets := make(map[string][]*CacheTarget)
	var args = []any{owner, ScopeEndpoint}
	for i := range impact.Targets {
		target := &impact.Targets[i]
		if !target.Related.HasDefault || target.EndpointID == "" {
			continue
		}
		if target.Related.hiddenDefault {
			target.EndpointDefault = "protected"
			continue
		}
		if _, seen := targets[target.EndpointID]; !seen {
			args = append(args, target.EndpointID)
		}
		targets[target.EndpointID] = append(targets[target.EndpointID], target)
	}
	if len(targets) == 0 {
		return nil
	}
	rows, err := tx.QueryContext(ctx, "SELECT a.endpoint_id,a.revision,a.secret_context,a.secret_ciphertext FROM request_adaptations a JOIN endpoints e ON e.id=a.endpoint_id WHERE e.user_id=? AND a.scope=? AND a.endpoint_id IN ("+strings.TrimSuffix(strings.Repeat("?,", len(targets)), ",")+")", args...)
	if err != nil {
		return nil
	}
	defer rows.Close()
	type entry struct {
		id, revision int64
		contextID    []byte
		ciphertext   string
	}
	var encrypted []entry
	for rows.Next() {
		var item entry
		if err := rows.Scan(&item.id, &item.revision, &item.contextID, &item.ciphertext); err != nil {
			return nil
		}
		encrypted = append(encrypted, item)
	}
	if rows.Err() != nil || rows.Close() != nil {
		return nil
	}
	return func() {
		for i, item := range encrypted {
			if ctx.Err() != nil {
				return
			}
			value, err := s.openSnapshot(Ref{Scope: ScopeEndpoint, ID: item.id}, item.revision, item.contextID, item.ciphertext)
			clear(item.contextID)
			encrypted[i] = entry{}
			if err != nil {
				continue
			}
			kind := endpointCacheDefault(value.Document.BodyDefaults)
			value.Clear()
			for _, target := range targets[strconv.FormatInt(item.id, 10)] {
				target.EndpointDefault = kind
			}
		}
	}
}

func endpointCacheDefault(section BodySection) string {
	for name, paths := range section.SensitivePaths {
		if rootOf(name) == "cache_control" && len(paths) > 0 {
			return "protected"
		}
	}
	// A partially configured or extended marker remains custom.
	var marker map[string]any
	if json.Unmarshal(section.Values["/cache_control"], &marker) != nil || marker["type"] != "ephemeral" {
		return "custom"
	}
	if len(marker) == 1 {
		return "5m"
	}
	if ttl, ok := marker["ttl"].(string); ok && len(marker) == 2 && (ttl == "5m" || ttl == "1h") {
		return ttl
	}
	return "custom"
}
