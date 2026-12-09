// Package likeshistory resolves persisted Likes catalogs during explicit offline upgrades.
package likeshistory

import (
	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/internal/game/likes"
	"github.com/waiting-here/NonbiriAPI/internal/game/likes/engine"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory/presets"
)

type Rules struct {
	*likes.Rules
	history  map[string]*selectedRules
	catalogs []duel.Catalog
}

func NewRules() (*Rules, error) {
	current, err := likes.NewRules()
	if err != nil {
		return nil, err
	}
	r := &Rules{Rules: current, history: make(map[string]*selectedRules)}
	for _, mode := range []string{"quick", "standard"} {
		for _, release := range []presets.Release{presets.BalanceV3, presets.PriorBalance, presets.Previous, presets.Legacy} {
			e, err := engine.NewWithCatalog(mode, release.Load)
			if err != nil {
				return nil, err
			}
			version := likes.RulesForMode(mode, e, release.DesignVersion())
			c, err := version.Catalog(mode)
			if err != nil {
				return nil, err
			}
			r.catalogs = append(r.catalogs, c)
			r.history[c.Hash] = &selectedRules{Rules: version, registry: r}
		}
	}
	return r, nil
}

func (r *Rules) CompatibleCatalogs() ([]duel.Catalog, error) {
	catalogs := make([]duel.Catalog, len(r.catalogs))
	copy(catalogs, r.catalogs)
	for i := range catalogs {
		catalogs[i].JSON = append([]byte(nil), catalogs[i].JSON...)
	}
	return catalogs, nil
}

func (r *Rules) ResolveCatalog(mode, hash string) (duel.Rules, error) {
	if _, err := r.Rules.ResolveCatalog(mode, hash); err == nil {
		return r, nil
	}
	if version := r.history[hash]; version != nil {
		return version.ResolveCatalog(mode, hash)
	}
	return nil, duel.ErrInvariant
}

// A selected historical rule exposes the catalog list but can resolve only its own mode and hash.
type selectedRules struct {
	*likes.Rules
	registry *Rules
}

func (r *selectedRules) CompatibleCatalogs() ([]duel.Catalog, error) {
	return r.registry.CompatibleCatalogs()
}
func (r *selectedRules) ResolveCatalog(mode, hash string) (duel.Rules, error) {
	if _, err := r.Rules.ResolveCatalog(mode, hash); err != nil {
		return nil, err
	}
	return r, nil
}
