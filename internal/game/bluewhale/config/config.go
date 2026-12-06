// Package config describes Blue Whale's adjustable entry and first-clear terms.
package config

import (
	"encoding/json"
	"maps"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/game"
)

const (
	EnabledKey                = "game_bluewhale_enabled"
	PriceKey                  = "game_bluewhale_price_milli"
	ExpressKey                = "game_bluewhale_express_first_reward_milli"
	VoyageKey                 = "game_bluewhale_voyage_first_reward_milli"
	DefaultPriceMilli         = 100_000
	DefaultExpressRewardMilli = 1_000_000
	DefaultVoyageRewardMilli  = 5_000_000
)

type Settings struct {
	Enabled                bool
	Price, Express, Voyage int64
}
type Wire struct {
	Enabled bool   `json:"enabled"`
	Price   string `json:"price"`
	Express string `json:"express_first_clear_reward"`
	Voyage  string `json:"voyage_first_clear_reward"`
}
type Patch struct {
	Enabled *bool   `json:"enabled,omitempty"`
	Price   *string `json:"price,omitempty"`
	Express *string `json:"express_first_clear_reward,omitempty"`
	Voyage  *string `json:"voyage_first_clear_reward,omitempty"`
}
type Codec struct{}
type compiled struct {
	settings Settings
	raw      map[string]string
}

func Compile(raw map[string]string) (Settings, error) {
	master, err := game.RawBool(raw, game.GamesEnabledKey, false)
	if err != nil {
		return Settings{}, err
	}
	enabled, err := game.RawBool(raw, EnabledKey, false)
	if err != nil || enabled && !master {
		return Settings{}, game.ErrInvalidConfig
	}
	price, err := game.RawAmount(raw, PriceKey, DefaultPriceMilli, 0)
	if err != nil {
		return Settings{}, err
	}
	express, err := game.RawAmount(raw, ExpressKey, DefaultExpressRewardMilli, 0)
	if err != nil {
		return Settings{}, err
	}
	voyage, err := game.RawAmount(raw, VoyageKey, DefaultVoyageRewardMilli, 0)
	return Settings{enabled, price, express, voyage}, err
}
func (s Settings) Wire() Wire {
	return Wire{s.Enabled, game.FormatAmount(s.Price), game.FormatAmount(s.Express), game.FormatAmount(s.Voyage)}
}
func (Codec) Keys() []string { return []string{EnabledKey, PriceKey, ExpressKey, VoyageKey} }
func (Codec) Compile(raw map[string]string) (game.ConfigValue, error) {
	s, err := Compile(raw)
	if err != nil {
		return nil, err
	}
	return compiled{s, map[string]string{EnabledKey: game.BoolRaw(s.Enabled), PriceKey: strconv.FormatInt(s.Price, 10), ExpressKey: strconv.FormatInt(s.Express, 10), VoyageKey: strconv.FormatInt(s.Voyage, 10)}}, nil
}
func (Codec) CompileWire(body json.RawMessage, master bool) (game.ConfigValue, error) {
	var wire Wire
	if err := game.DecodeConfigPatch(body, &wire); err != nil {
		return nil, err
	}
	price, err := game.ParseAmount(wire.Price)
	if err != nil {
		return nil, err
	}
	express, err := game.ParseAmount(wire.Express)
	if err != nil {
		return nil, err
	}
	voyage, err := game.ParseAmount(wire.Voyage)
	if err != nil {
		return nil, err
	}
	return (Codec{}).Compile(map[string]string{game.GamesEnabledKey: game.BoolRaw(master), EnabledKey: game.BoolRaw(wire.Enabled), PriceKey: strconv.FormatInt(price, 10), ExpressKey: strconv.FormatInt(express, 10), VoyageKey: strconv.FormatInt(voyage, 10)})
}
func (Codec) ValidatePatch(body json.RawMessage) error {
	var patch Patch
	return game.DecodeConfigPatch(body, &patch)
}
func (c Codec) Merge(current game.ConfigValue, body json.RawMessage, master bool) (game.ConfigValue, error) {
	if err := c.ValidatePatch(body); err != nil {
		return nil, err
	}
	var next Wire
	if err := game.MergeConfigFields(current.Wire(), body, &next); err != nil {
		return nil, err
	}
	return c.CompileWire(game.ConfigJSON(next), master)
}
func (c compiled) Enabled() bool          { return c.settings.Enabled }
func (c compiled) NeedsReady() bool       { return false }
func (c compiled) Raw() map[string]string { return maps.Clone(c.raw) }
func (c compiled) Wire() json.RawMessage  { return game.ConfigJSON(c.settings.Wire()) }
func (c compiled) UserWire(available func(string, string) bool) json.RawMessage {
	w := c.settings.Wire()
	w.Enabled = w.Enabled && available("express", "")
	return game.ConfigJSON(w)
}
func Descriptor() game.ModuleDescriptor {
	return game.ModuleDescriptor{ID: game.BlueWhaleID, Version: 1, StableOrder: 9, Modes: []string{"express", "voyage", "endless"}, ResourcePrefixes: []string{"bw_"}, HomeRouteID: "game-bluewhale", ContinuationIDs: []string{"bluewhale_session"}, Codec: Codec{}, BoardIDs: []string{"bluewhale_speedrun", "bluewhale_score"}, Routes: []game.RouteDeclaration{
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions"},
		{Station: "user", Method: "GET", Pattern: "/api/games/bluewhale/session", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/finish", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/seal", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/resume", Continuation: true},
		{Station: "user", Method: "GET", Pattern: "/api/games/bluewhale/leaderboard"},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/abandon", Continuation: true},
	}}
}

func ValidMode(mode string) bool {
	return mode == "express" || mode == "voyage" || mode == "endless"
}

type Snapshot struct {
	Wire
	Available           bool `json:"available"`
	ExpressFirstCleared bool `json:"express_first_cleared"`
	VoyageFirstCleared  bool `json:"voyage_first_cleared"`
}
