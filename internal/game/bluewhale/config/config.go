// Package config describes Blue Whale's adjustable entry and first-clear terms.
package config

import (
	"encoding/json"
	"maps"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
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
	Enabled                                           bool
	Price, Express, Voyage, Endless, Bossrush, Escort int64

	ExpressA1, ExpressA4, ExpressA8, ExpressA11, ExpressA14, ExpressA17 int64
	VoyageA1, VoyageA4, VoyageA8, VoyageA11, VoyageA14, VoyageA17       int64
	EndlessA1, EndlessA4, EndlessA8, EndlessA11, EndlessA14, EndlessA17 int64
}

type Progress struct {
	Clears        map[string][]int `json:"clears"`
	Badges        []string         `json:"badges"`
	ClaimedBadges []string         `json:"claimed_badges"`
}

// Reward looks up the independently configured amount for an already validated start.
func (s Settings) Reward(mode string, challenge int) int64 {
	var tier int
	switch {
	case challenge < 0 || challenge > replay.MaxChallenge:
		return 0
	case challenge >= 17:
		tier = 6
	case challenge >= 14:
		tier = 5
	case challenge >= 11:
		tier = 4
	case challenge >= 8:
		tier = 3
	case challenge >= 4:
		tier = 2
	case challenge >= 1:
		tier = 1
	}
	switch mode {
	case "express":
		return [...]int64{s.Express, s.ExpressA1, s.ExpressA4, s.ExpressA8, s.ExpressA11, s.ExpressA14, s.ExpressA17}[tier]
	case "voyage":
		return [...]int64{s.Voyage, s.VoyageA1, s.VoyageA4, s.VoyageA8, s.VoyageA11, s.VoyageA14, s.VoyageA17}[tier]
	case "endless":
		return [...]int64{s.Endless, s.EndlessA1, s.EndlessA4, s.EndlessA8, s.EndlessA11, s.EndlessA14, s.EndlessA17}[tier]
	case "bossrush":
		return s.Bossrush
	case "escort":
		return s.Escort
	default:
		return 0
	}
}

type Wire struct {
	Enabled    bool   `json:"enabled"`
	Price      string `json:"price"`
	Express    string `json:"express_first_clear_reward"`
	ExpressA1  string `json:"express_first_clear_reward_a1"`
	ExpressA4  string `json:"express_first_clear_reward_a4"`
	ExpressA8  string `json:"express_first_clear_reward_a8"`
	ExpressA11 string `json:"express_first_clear_reward_a11"`
	ExpressA14 string `json:"express_first_clear_reward_a14"`
	ExpressA17 string `json:"express_first_clear_reward_a17"`
	Voyage     string `json:"voyage_first_clear_reward"`
	VoyageA1   string `json:"voyage_first_clear_reward_a1"`
	VoyageA4   string `json:"voyage_first_clear_reward_a4"`
	VoyageA8   string `json:"voyage_first_clear_reward_a8"`
	VoyageA11  string `json:"voyage_first_clear_reward_a11"`
	VoyageA14  string `json:"voyage_first_clear_reward_a14"`
	VoyageA17  string `json:"voyage_first_clear_reward_a17"`
	Endless    string `json:"endless_first_clear_reward"`
	EndlessA1  string `json:"endless_first_clear_reward_a1"`
	EndlessA4  string `json:"endless_first_clear_reward_a4"`
	EndlessA8  string `json:"endless_first_clear_reward_a8"`
	EndlessA11 string `json:"endless_first_clear_reward_a11"`
	EndlessA14 string `json:"endless_first_clear_reward_a14"`
	EndlessA17 string `json:"endless_first_clear_reward_a17"`
	Bossrush   string `json:"bossrush_first_clear_reward"`
	Escort     string `json:"escort_first_clear_reward"`
}

type Patch struct {
	Enabled    *bool   `json:"enabled,omitempty"`
	Price      *string `json:"price,omitempty"`
	Express    *string `json:"express_first_clear_reward,omitempty"`
	ExpressA1  *string `json:"express_first_clear_reward_a1,omitempty"`
	ExpressA4  *string `json:"express_first_clear_reward_a4,omitempty"`
	ExpressA8  *string `json:"express_first_clear_reward_a8,omitempty"`
	ExpressA11 *string `json:"express_first_clear_reward_a11,omitempty"`
	ExpressA14 *string `json:"express_first_clear_reward_a14,omitempty"`
	ExpressA17 *string `json:"express_first_clear_reward_a17,omitempty"`
	Voyage     *string `json:"voyage_first_clear_reward,omitempty"`
	VoyageA1   *string `json:"voyage_first_clear_reward_a1,omitempty"`
	VoyageA4   *string `json:"voyage_first_clear_reward_a4,omitempty"`
	VoyageA8   *string `json:"voyage_first_clear_reward_a8,omitempty"`
	VoyageA11  *string `json:"voyage_first_clear_reward_a11,omitempty"`
	VoyageA14  *string `json:"voyage_first_clear_reward_a14,omitempty"`
	VoyageA17  *string `json:"voyage_first_clear_reward_a17,omitempty"`
	Endless    *string `json:"endless_first_clear_reward,omitempty"`
	EndlessA1  *string `json:"endless_first_clear_reward_a1,omitempty"`
	EndlessA4  *string `json:"endless_first_clear_reward_a4,omitempty"`
	EndlessA8  *string `json:"endless_first_clear_reward_a8,omitempty"`
	EndlessA11 *string `json:"endless_first_clear_reward_a11,omitempty"`
	EndlessA14 *string `json:"endless_first_clear_reward_a14,omitempty"`
	EndlessA17 *string `json:"endless_first_clear_reward_a17,omitempty"`
	Bossrush   *string `json:"bossrush_first_clear_reward,omitempty"`
	Escort     *string `json:"escort_first_clear_reward,omitempty"`
}
type Codec struct{}
type compiled struct {
	settings Settings
	raw      map[string]string
}
type amountField struct {
	key      string
	fallback int64
	milli    *int64
	display  *string
}

// Keep reads, patches, wire responses and persisted keys on the same list.
func amounts(s *Settings, w *Wire) []amountField {
	return []amountField{
		{PriceKey, DefaultPriceMilli, &s.Price, &w.Price},
		{ExpressKey, DefaultExpressRewardMilli, &s.Express, &w.Express},
		{"game_bluewhale_express_first_reward_a1_milli", 200_000, &s.ExpressA1, &w.ExpressA1},
		{"game_bluewhale_express_first_reward_a4_milli", 600_000, &s.ExpressA4, &w.ExpressA4},
		{"game_bluewhale_express_first_reward_a8_milli", 1_000_000, &s.ExpressA8, &w.ExpressA8},
		{"game_bluewhale_express_first_reward_a11_milli", 1_000_000, &s.ExpressA11, &w.ExpressA11},
		{"game_bluewhale_express_first_reward_a14_milli", 1_000_000, &s.ExpressA14, &w.ExpressA14},
		{"game_bluewhale_express_first_reward_a17_milli", 1_000_000, &s.ExpressA17, &w.ExpressA17},
		{VoyageKey, DefaultVoyageRewardMilli, &s.Voyage, &w.Voyage},
		{"game_bluewhale_voyage_first_reward_a1_milli", 1_000_000, &s.VoyageA1, &w.VoyageA1},
		{"game_bluewhale_voyage_first_reward_a4_milli", 3_000_000, &s.VoyageA4, &w.VoyageA4},
		{"game_bluewhale_voyage_first_reward_a8_milli", 5_000_000, &s.VoyageA8, &w.VoyageA8},
		{"game_bluewhale_voyage_first_reward_a11_milli", 5_000_000, &s.VoyageA11, &w.VoyageA11},
		{"game_bluewhale_voyage_first_reward_a14_milli", 5_000_000, &s.VoyageA14, &w.VoyageA14},
		{"game_bluewhale_voyage_first_reward_a17_milli", 5_000_000, &s.VoyageA17, &w.VoyageA17},
		{"game_bluewhale_endless_first_reward_milli", 1_000_000, &s.Endless, &w.Endless},
		{"game_bluewhale_endless_first_reward_a1_milli", 200_000, &s.EndlessA1, &w.EndlessA1},
		{"game_bluewhale_endless_first_reward_a4_milli", 600_000, &s.EndlessA4, &w.EndlessA4},
		{"game_bluewhale_endless_first_reward_a8_milli", 1_000_000, &s.EndlessA8, &w.EndlessA8},
		{"game_bluewhale_endless_first_reward_a11_milli", 1_000_000, &s.EndlessA11, &w.EndlessA11},
		{"game_bluewhale_endless_first_reward_a14_milli", 1_000_000, &s.EndlessA14, &w.EndlessA14},
		{"game_bluewhale_endless_first_reward_a17_milli", 1_000_000, &s.EndlessA17, &w.EndlessA17},
		{"game_bluewhale_bossrush_first_reward_milli", 500_000, &s.Bossrush, &w.Bossrush},
		{"game_bluewhale_escort_first_reward_milli", 1_500_000, &s.Escort, &w.Escort},
	}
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
	s := Settings{Enabled: enabled}
	for _, field := range amounts(&s, &Wire{}) {
		*field.milli, err = game.RawAmount(raw, field.key, field.fallback, 0)
		if err != nil {
			return Settings{}, err
		}
	}
	return s, nil
}
func (s Settings) Wire() Wire {
	w := Wire{Enabled: s.Enabled}
	for _, field := range amounts(&s, &w) {
		*field.display = game.FormatAmount(*field.milli)
	}
	return w
}

// DefaultAmounts supplies fresh database seeds from the same reward bands as gameplay.
func DefaultAmounts() map[string]string {
	defaults := make(map[string]string)
	for _, field := range amounts(&Settings{}, &Wire{}) {
		defaults[field.key] = strconv.FormatInt(field.fallback, 10)
	}
	return defaults
}

func (Codec) Keys() []string {
	keys := []string{EnabledKey}
	for _, field := range amounts(&Settings{}, &Wire{}) {
		keys = append(keys, field.key)
	}
	return keys
}
func (Codec) Compile(raw map[string]string) (game.ConfigValue, error) {
	s, err := Compile(raw)
	if err != nil {
		return nil, err
	}
	out := map[string]string{EnabledKey: game.BoolRaw(s.Enabled)}
	for _, field := range amounts(&s, &Wire{}) {
		out[field.key] = strconv.FormatInt(*field.milli, 10)
	}
	return compiled{s, out}, nil
}
func (c Codec) CompileWire(body json.RawMessage, master bool) (game.ConfigValue, error) {
	var w Wire
	if err := game.DecodeConfigPatch(body, &w); err != nil {
		return nil, err
	}
	raw := map[string]string{game.GamesEnabledKey: game.BoolRaw(master), EnabledKey: game.BoolRaw(w.Enabled)}
	for _, field := range amounts(&Settings{}, &w) {
		amount, err := game.ParseAmount(*field.display)
		if err != nil {
			return nil, err
		}
		raw[field.key] = strconv.FormatInt(amount, 10)
	}
	return c.Compile(raw)
}
func (Codec) ValidatePatch(body json.RawMessage) error { return game.DecodeConfigPatch(body, &Patch{}) }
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

const BadgeClaimsRoute = "/api/games/bluewhale/badge-claims"

func Descriptor() game.ModuleDescriptor {
	return game.ModuleDescriptor{ID: game.BlueWhaleID, Version: 3, StableOrder: 9, Modes: []string{"express", "voyage", "endless", "bossrush", "escort"}, ResourcePrefixes: []string{"bw_"}, HomeRouteID: "game-bluewhale", ContinuationIDs: []string{"bluewhale_session"}, Codec: Codec{}, BoardIDs: []string{"bluewhale_express", "bluewhale_voyage", "bluewhale_endless", "bluewhale_bossrush", "bluewhale_escort"}, Routes: []game.RouteDeclaration{
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions"},
		{Station: "user", Method: "POST", Pattern: BadgeClaimsRoute},
		{Station: "user", Method: "GET", Pattern: "/api/games/bluewhale/session", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/finish", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/seal", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/resume", Continuation: true},
		{Station: "user", Method: "GET", Pattern: "/api/games/bluewhale/state", Continuation: true},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/checkpoint", Continuation: true},
		{Station: "user", Method: "GET", Pattern: "/api/games/bluewhale/leaderboard"},
		{Station: "user", Method: "GET", Pattern: "/api/games/bluewhale/rule-closures"},
		{Station: "user", Method: "POST", Pattern: "/api/games/bluewhale/sessions/{id}/abandon", Continuation: true},
	}}
}

func ValidMode(mode string) bool {
	return mode == "express" || mode == "voyage" || mode == "endless" || mode == "bossrush" || mode == "escort"
}

type Snapshot struct {
	Wire
	Available           bool `json:"available"`
	ExpressFirstCleared bool `json:"express_first_cleared"`
	VoyageFirstCleared  bool `json:"voyage_first_cleared"`
}
