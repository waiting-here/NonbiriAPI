package charityrouting

import (
	"context"
	"database/sql"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/charityscope"
	"github.com/waiting-here/NonbiriAPI/internal/connector"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/requestadaptation"
)

// Use the same approved uses, selected services and visibility rules as the
// binding editor. Never include a key, donor, service address or hidden count.
func (s *Service) charityCacheImpactTx(ctx context.Context, tx *sql.Tx, role roleKind, scope charityscope.Scope, model storedModel, bindingID int64) *requestadaptation.CacheImpact {
	impact := &requestadaptation.CacheImpact{Targets: []requestadaptation.CacheTarget{}, Limited: scope.RestrictedKeys()}
	if role != roleAdmin {
		if authz.RequireStewardPermission(ctx, tx, scope.ActorID, "charity.read") != nil || scope.RestrictedKeys() && scope.DonationScope == authz.DonationScopeNone {
			impact.Limited = true
			return impact
		}
	}
	value, err := readBindingGroupsTx(ctx, tx, model.id, false)
	if err != nil {
		return nil
	}
	if scope.RestrictedKeys() {
		now, err := s.nowUnix()
		if err != nil {
			return nil
		}
		value, err = scopedBindingsTx(ctx, tx, scope, value, now)
		if err != nil {
			return nil
		}
	}
	relatedScope := requestadaptation.ScopeBinding
	if bindingID > 0 {
		relatedScope = requestadaptation.ScopeCharityModel
	}
	var ids []int64
	related := make(map[string]int64, len(value.Bindings))
	for _, binding := range value.Bindings {
		id, err := strconv.ParseInt(binding.ID, 10, 64)
		if err != nil {
			return nil
		}
		if bindingID > 0 {
			if id != bindingID {
				continue
			}
			id = model.id
		}
		ids = append(ids, id)
		related[binding.ID] = id
	}
	settings, err := requestadaptation.ReadCachePartitionsTx(ctx, tx, relatedScope, ids)
	if err != nil {
		return nil
	}
	for _, binding := range value.Bindings {
		id, ok := related[binding.ID]
		if !ok {
			continue
		}
		for i, target := range binding.Targets {
			var services []contract.NativeService
			if model.modelTypes.Supports(contract.OperationChatCompletions) {
				for _, route := range target.ServiceRoutes {
					if route.Operation == contract.OperationChatCompletions {
						services = append(services, route.NativeService)
					}
				}
			}
			impact.Targets = append(impact.Targets, requestadaptation.CacheTarget{
				Binding: binding.Ord + 1, Position: i + 1, Connector: string(target.ConnectorType), UpstreamModel: target.UpstreamModelID,
				Mapping: connector.ChatCacheMapping(target.ConnectorType, target.UpstreamModelID, services), Related: settings[id],
			})
		}
	}
	return impact
}
