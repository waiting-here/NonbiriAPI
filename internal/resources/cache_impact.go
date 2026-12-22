package resources

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/connectionstore"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

// personalCacheImpactTx runs after checking ownership of the edited resource.
// Check both sides of every binding, including when listing uses of an endpoint.
func personalCacheImpactTx(ctx context.Context, tx *sql.Tx, userID, endpointID, modelID int64) *requestadaptation.CacheImpact {
	impact := &requestadaptation.CacheImpact{Targets: []requestadaptation.CacheTarget{}}
	scope := requestadaptation.ScopePersonalModel
	where := "e.id=?"
	id := endpointID
	if modelID > 0 {
		scope = requestadaptation.ScopeEndpoint
		where = "m.id=?"
		id = modelID
	}
	rows, err := tx.QueryContext(ctx, `SELECT m.id,m.full_name,m.model_types,b.ord,t.ord,t.upstream_model_id,
t.native_service_mask,k.id,e.id,e.connector_type
FROM model_bindings b
JOIN models m ON m.id=b.model_id
JOIN model_binding_targets t ON t.binding_id=b.id
JOIN endpoint_keys k ON k.id=t.endpoint_key_id
JOIN endpoints e ON e.id=k.endpoint_id
WHERE m.user_id=? AND e.user_id=? AND `+where+`
ORDER BY m.id,b.ord,b.id,t.ord,t.id LIMIT ?`, userID, userID, id, maxBindingBatch+1)
	if err != nil {
		return nil
	}
	defer rows.Close()
	type entry struct {
		target                 requestadaptation.CacheTarget
		key, related, services int64
		modelTypes             modeltype.Set
	}
	var entries []entry
	var keys, ids []int64
	for rows.Next() {
		if len(entries) == maxBindingBatch {
			impact.Truncated = true
			break
		}
		var v entry
		var model, endpoint int64
		t := &v.target
		if err := rows.Scan(&model, &t.Model, &v.modelTypes, &t.Binding, &t.Position, &t.UpstreamModel, &v.services, &v.key, &endpoint, &t.Connector); err != nil {
			return nil
		}
		t.Binding++
		t.Position++
		if modelID > 0 {
			v.related = endpoint
			t.EndpointID = strconv.FormatInt(endpoint, 10)
			t.Model = ""
		} else {
			v.related = model
		}
		entries = append(entries, v)
		keys = append(keys, v.key)
		ids = append(ids, v.related)
	}
	if rows.Err() != nil || rows.Close() != nil {
		return nil
	}
	if len(entries) == 0 {
		return impact
	}
	grants, err := connectionstore.LoadSelfGrantsTx(ctx, tx, userID, keys)
	if err != nil {
		return nil
	}
	settings, err := requestadaptation.ReadCachePartitionsTx(ctx, tx, scope, ids)
	if err != nil {
		return nil
	}
	for _, v := range entries {
		t := v.target
		t.Related = settings[v.related]
		t.Mapping = "inactive"
		grant, ok := grants[v.key]
		if ok && v.modelTypes.Supports(contract.OperationChatCompletions) {
			selected, err := contract.NativeServicesFromMask(v.services)
			if err != nil {
				return nil
			}
			routes, err := connector.ResolveServiceRoutes(grant.ConfiguredType, selected.Intersect(grant.EffectiveServices), grant.RerankFormat, contract.OperationChatCompletions)
			if err != nil && !errors.Is(err, connector.ErrNoServiceRoute) {
				return nil
			}
			var services []contract.NativeService
			for _, route := range routes {
				services = append(services, route.NativeService)
			}
			t.Mapping = connector.ChatCacheMapping(grant.ConfiguredType, t.UpstreamModel, services)
		}
		impact.Targets = append(impact.Targets, t)
	}
	return impact
}
