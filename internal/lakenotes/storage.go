package lakenotes

import (
	storedcheckpoint "github.com/waiting-here/NonbiriAPI/internal/lakenotes/checkpoint"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

// Profiles retain their encoding as the compatible catalog grows. Checkpoints
// carry a separate format version because movement state participates in replay.
const (
	profileStorageVersion = 1
	castStorageVersion    = storedcheckpoint.Version
)

func decodeStoredProfile(version int, identity string, raw []byte) (rules.Profile, error) {
	if version != profileStorageVersion || identity != rules.RulesID {
		return rules.Profile{}, ErrInvariant
	}
	return rules.DecodeProfile(raw)
}

func decodeStoredCast(version int, identity string, raw []byte) (rules.Cast, error) {
	if version != castStorageVersion || identity != rules.RulesID {
		return rules.Cast{}, ErrInvariant
	}
	return storedcheckpoint.Decode(raw)
}

func castEnded(c rules.Cast) bool {
	return c.Phase == "cancelled" || c.Terminal()
}

// Cancellation archives a paused, unfinished rules checkpoint without replaying it.
func decodeCancelledCast(version int, identity string, raw []byte) (rules.Cast, error) {
	c, err := decodeStoredCast(version, identity, raw)
	if err != nil || (c.Phase != "waiting" && c.Phase != "playing") || !c.Paused || c.Held || c.Reward != nil || c.Result != nil {
		return rules.Cast{}, ErrInvariant
	}
	return c, nil
}
