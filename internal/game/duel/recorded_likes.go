package duel

import (
	"context"
	"database/sql"
	"encoding/json"
)

type projection interface {
	Inspect(string, json.RawMessage) (RuleInfo, error)
	View(string, json.RawMessage, int, bool, json.RawMessage) (json.RawMessage, error)
	Archive(string, json.RawMessage) (json.RawMessage, error)
	RoundView(string, json.RawMessage, int, bool) (json.RawMessage, error)
}

func (v *sessionRecord) projection() projection {
	if v.Payload.Recorded {
		return recordedLikes{}
	}
	return v.rules
}

// recordedLikes reads final public views previously produced by a released rule.
// It has no methods for acting, advancing or settling a game.
type recordedLikes struct{}
type recordedState struct {
	Info     RuleInfo        `json:"info"`
	ViewData json.RawMessage `json:"view"`
}

// Anonymous releases retain only the terminal public player board.
func validateLikesBoard(raw json.RawMessage) error {
	var v struct {
		Players []struct {
			Role  string
			Fog   bool
			Likes *int64
		}
		Locked json.RawMessage `json:"locked_plan"`
	}
	if json.Unmarshal(raw, &v) != nil || len(v.Players) != 2 || len(v.Locked) > 0 && string(v.Locked) != "null" {
		return ErrInvariant
	}
	for _, p := range v.Players {
		if p.Role == "" || p.Likes == nil || p.Fog {
			return ErrInvariant
		}
	}
	return nil
}

func readRecorded(raw json.RawMessage) (recordedState, error) {
	var v recordedState
	if Decode(raw, &v) != nil || v.Info.Round < 1 || validateLikesBoard(v.ViewData) != nil {
		return v, ErrInvariant
	}
	return v, nil
}
func (recordedLikes) Inspect(_ string, raw json.RawMessage) (RuleInfo, error) {
	v, err := readRecorded(raw)
	return v.Info, err
}
func (recordedLikes) View(_ string, raw json.RawMessage, seat int, terminal bool, own json.RawMessage) (json.RawMessage, error) {
	if !terminal || seat < 0 || seat > 1 || len(own) > 0 {
		return nil, ErrInvariant
	}
	v, err := readRecorded(raw)
	return v.ViewData, err
}
func (r recordedLikes) Archive(mode string, raw json.RawMessage) (json.RawMessage, error) {
	return r.View(mode, raw, 0, true, nil)
}
func (recordedLikes) RoundView(_ string, raw json.RawMessage, seat int, terminal bool) (json.RawMessage, error) {
	var fact struct {
		Round int `json:"round"`
	}
	if !terminal || seat < 0 || seat > 1 || json.Unmarshal(raw, &fact) != nil || fact.Round < 1 || fact.Round > 75 {
		return nil, ErrInvariant
	}
	return raw, nil
}

const recordedCatalogFrom = ` FROM game_likes_recorded_catalogs r JOIN game_duel_catalogs c USING(game_key,content_hash) `
const recordedCatalogColumns = `r.mode,r.content_hash,r.snapshot_sha256,c.catalog_json,c.design_version,c.rules_version,c.schema_version`

func readRecordedCatalog(row scanner) (json.RawMessage, error) {
	var mode, hash, checksum, raw, design string
	var rules, schema int
	if err := row.Scan(&mode, &hash, &checksum, &raw, &design, &rules, &schema); err != nil {
		return nil, err
	}
	var header struct {
		Hash   string `json:"content_hash"`
		Design string `json:"design_version"`
		Rules  int    `json:"rules_version"`
		Schema int    `json:"schema_version"`
		Config struct {
			Mode string `json:"mode"`
		} `json:"config"`
	}
	if digest([]byte(raw)) != checksum || json.Unmarshal([]byte(raw), &header) != nil || header.Hash != hash || header.Config.Mode != mode || header.Design != design || header.Rules != rules || header.Schema != schema {
		return nil, ErrInvariant
	}
	return json.RawMessage(raw), nil
}
func recordedLikesCatalog(ctx context.Context, tx *sql.Tx, mode, hash string) (json.RawMessage, error) {
	return readRecordedCatalog(tx.QueryRowContext(ctx, `SELECT `+recordedCatalogColumns+recordedCatalogFrom+` WHERE r.mode=? AND r.content_hash=?`, mode, hash))
}
func (s *Service) recordedLikesCatalogs(ctx context.Context) ([]json.RawMessage, error) {
	rows, err := s.readDatabase.QueryContext(ctx, `SELECT `+recordedCatalogColumns+recordedCatalogFrom+` ORDER BY r.catalog_order`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []json.RawMessage
	for rows.Next() {
		body, err := readRecordedCatalog(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, body)
	}
	return result, rows.Err()
}
