package lakenotes

import (
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/rules"
)

// Profiles retain their encoding as the compatible catalog grows. Checkpoints
// carry a separate format version because movement state participates in replay.
const (
	profileStorageVersion    = 1
	castStorageVersion       = 2
	priorCastRulesID         = "lake-notes-d1be1134679327c43a38766d857cb0d3131659d2049cf7ea667034bcf727255e"
	collectionPriorRulesID   = "lake-notes-ad5825786cb2c4ac97648df2cfa865457de7dd141f51fdc95abcb99b2aec1d97"
	cloningPriorRulesID      = "lake-notes-69248b547d87b06e1d6279bfbfb27937c0015d514cbdd6040d11ad796977dba3"
	barbedPriorRulesID       = "lake-notes-b2881b03d0dc7e6fe36fe2aea79dcd67c57e0489fbee6e7e5475232b9768f8de"
	profileCodecPriorRulesID = "lake-notes-33f47677b8f2d324619d6fa55bcfee0704a7fe5734c90870e0e33911894fd3bd"
)

func decodeStoredProfile(version int, raw []byte) (rules.Profile, error) {
	if version != profileStorageVersion {
		return rules.Profile{}, ErrInvariant
	}
	return rules.DecodeProfile(raw)
}

func decodeStoredCast(version int, identity string, raw []byte) (rules.Cast, error) {
	if version == castStorageVersion && identity == rules.RulesID {
		// The typed decoder already checks the current identity and every state
		// invariant. Older identities alone need a compatibility projection.
		return decodeCurrentCast(raw)
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return rules.Cast{}, ErrInvariant
	}
	var savedID string
	if json.Unmarshal(fields["rules_id"], &savedID) != nil || savedID != identity {
		return rules.Cast{}, ErrInvariant
	}
	switch version {
	case 1:
		if identity != priorCastRulesID {
			return rules.Cast{}, ErrInvariant
		}
		// Keep the sampled encounter, motion RNG, progress and earned rewards.
		// New movement fields start at zero; already hooked fish need no new pause.
	case castStorageVersion:
		if identity != collectionPriorRulesID && identity != cloningPriorRulesID && identity != profileCodecPriorRulesID && identity != barbedPriorRulesID {
			return rules.Cast{}, ErrInvariant
		}
		// Compatible profile changes preserve the saved cast physics.
	default:
		return rules.Cast{}, ErrInvariant
	}
	fields["rules_id"], _ = json.Marshal(rules.RulesID)
	// Old checkpoints retain the original barbed follow physics. New casts
	// omit this flag and use the current common-fish-only behavior.
	var snapshot map[string]json.RawMessage
	if json.Unmarshal(fields["snapshot"], &snapshot) != nil || snapshot == nil {
		return rules.Cast{}, ErrInvariant
	}
	snapshot["legacyBarbedFollow"] = json.RawMessage("true")
	fields["snapshot"], _ = json.Marshal(snapshot)
	raw, err := json.Marshal(fields)
	if err != nil {
		return rules.Cast{}, err
	}
	return rules.DecodeCast(raw)
}

func castEnded(c rules.Cast) bool {
	return c.Phase == "cancelled" || c.Terminal()
}

// Cancellation archives a paused, unfinished rules checkpoint without replaying it.
func decodeCancelledCast(version int, identity string, raw []byte, tick uint64) (rules.Cast, error) {
	c, err := decodeStoredCast(version, identity, raw)
	if err != nil {
		// Earlier cancellation records carried the lifecycle phase inside the snapshot.
		var fields map[string]json.RawMessage
		var plan struct {
			BiteTick uint64 `json:"biteTick"`
		}
		if len(raw) > 65536 || json.Unmarshal(raw, &fields) != nil || string(fields["phase"]) != `"cancelled"` || json.Unmarshal(fields["plan"], &plan) != nil {
			return rules.Cast{}, ErrInvariant
		}
		fields["phase"] = json.RawMessage(`"playing"`)
		if tick < plan.BiteTick {
			fields["phase"] = json.RawMessage(`"waiting"`)
		}
		raw, err = json.Marshal(fields)
		if err != nil {
			return rules.Cast{}, err
		}
		c, err = decodeStoredCast(version, identity, raw)
	}
	if err != nil || (c.Phase != "waiting" && c.Phase != "playing") || !c.Paused || c.Held || c.Reward != nil || c.Result != nil {
		return rules.Cast{}, ErrInvariant
	}
	return c, nil
}
