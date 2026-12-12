package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
)

// Status describes the recorded check. In observation mode it does not
// restrict the account. A nil export means no check has been retained.
type DiscordAccessExport struct {
	Status    string                    `json:"status"`
	CheckedAt int64                     `json:"checked_at"`
	Guilds    []DiscordMembershipExport `json:"guilds"`
}

type DiscordMembershipExport struct {
	GuildID          string   `json:"guild_id"`
	Present          bool     `json:"present"`
	Roles            []string `json:"roles"`
	ObservedAtUnixNS string   `json:"observed_at_unix_ns"`
}

// Read the same account snapshot as the rest of the export. Keep scheduling
// and policy fingerprints private even if new internal fields are added.
func exportDiscordAccess(ctx context.Context, tx *sql.Tx, userID int64) (*DiscordAccessExport, error) {
	var result DiscordAccessExport
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT status,checked_at,facts FROM discord_access_checks WHERE user_id=?`, userID).Scan(&result.Status, &result.CheckedAt, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var observations map[string]struct {
		Present bool     `json:"present"`
		Roles   []string `json:"roles"`
		At      int64    `json:"at"`
	}
	if err = json.Unmarshal(raw, &observations); err != nil {
		return nil, err
	}
	result.Guilds = make([]DiscordMembershipExport, 0, len(observations))
	for _, id := range slices.Sorted(maps.Keys(observations)) {
		observation := observations[id]
		if observation.Roles == nil {
			observation.Roles = []string{}
		}
		result.Guilds = append(result.Guilds, DiscordMembershipExport{
			GuildID: id, Present: observation.Present, Roles: observation.Roles,
			ObservedAtUnixNS: strconv.FormatInt(observation.At, 10),
		})
	}
	return &result, nil
}
