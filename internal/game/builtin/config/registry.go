// Package config supplies the storage-neutral built-in module catalog.
// Database validation can use it without importing persistent runtimes.
package config

import (
	"github.com/waiting-here/NonbiriAPI/internal/game"
	biddingconfig "github.com/waiting-here/NonbiriAPI/internal/game/bidding/config"
	blackjackconfig "github.com/waiting-here/NonbiriAPI/internal/game/blackjack/config"
	blueconfig "github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	fishingconfig "github.com/waiting-here/NonbiriAPI/internal/game/fishing/config"
	gwentconfig "github.com/waiting-here/NonbiriAPI/internal/game/gwent/config"
	likesconfig "github.com/waiting-here/NonbiriAPI/internal/game/likes/config"
	linklinkconfig "github.com/waiting-here/NonbiriAPI/internal/game/linklink/config"
	rpsconfig "github.com/waiting-here/NonbiriAPI/internal/game/rps/config"
	catchconfig "github.com/waiting-here/NonbiriAPI/internal/game/steadycatch/config"
	lakeconfig "github.com/waiting-here/NonbiriAPI/internal/lakenotes/config"
)

func Registry() (*game.Registry, error) {
	registry := game.NewRegistry()
	for _, descriptor := range []game.ModuleDescriptor{fishingconfig.Descriptor(), linklinkconfig.Descriptor(), rpsconfig.Descriptor(), biddingconfig.Descriptor(), likesconfig.Descriptor(), blackjackconfig.Descriptor(), gwentconfig.Descriptor(), catchconfig.Descriptor(), lakeconfig.Descriptor(), blueconfig.Descriptor()} {
		if err := registry.Register(descriptor); err != nil {
			return nil, err
		}
	}
	if err := registry.Seal(); err != nil {
		return nil, err
	}
	return registry, nil
}
