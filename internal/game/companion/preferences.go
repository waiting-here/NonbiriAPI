package companion

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

var errPreferencesChanged = errors.New("companion preferences changed")

type preferences struct {
	Memory     string `json:"memory"`
	Contribute bool   `json:"contribute"`
}

type preferenceCheck struct {
	Memory     string `json:"memory"`
	Contribute *bool  `json:"contribute"`
}

func validMemory(m string) bool {
	return m == "none" || m == "opponent" || m == "shared"
}

func (c *preferenceCheck) check(current preferences) error {
	if c == nil {
		return nil
	}
	if !validMemory(c.Memory) || c.Contribute == nil {
		return errInput
	}
	if current.Memory != c.Memory || current.Contribute != *c.Contribute {
		return errPreferencesChanged
	}
	return nil
}

func getPrefs(ctx context.Context, tx *sql.Tx, user int64, game string) (preferences, error) {
	p := preferences{Memory: "none"}
	err := tx.QueryRowContext(ctx, `SELECT memory,contribute FROM companion_preferences WHERE user_id=? AND game=?`, user, game).Scan(&p.Memory, &p.Contribute)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return p, err
}

// PATCH changes one choice at a time. Compare just that choice inside the
// writer transaction so edits to the other choice survive across tabs.
func (p *preferences) apply(body Raw) error {
	var memory struct {
		From string `json:"expected_memory"`
		To   string `json:"memory"`
	}
	if strict(body, &memory) == nil {
		if !validMemory(memory.From) || !validMemory(memory.To) {
			return errInput
		}
		if p.Memory != memory.From && p.Memory != memory.To {
			return errPreferencesChanged
		}
		p.Memory = memory.To
		return nil
	}
	var sharing struct {
		From *bool `json:"expected_contribute"`
		To   *bool `json:"contribute"`
	}
	if strict(body, &sharing) != nil || sharing.From == nil || sharing.To == nil {
		return errInput
	}
	if p.Contribute != *sharing.From && p.Contribute != *sharing.To {
		return errPreferencesChanged
	}
	p.Contribute = *sharing.To
	return nil
}

func savePreferences(ctx context.Context, tx *sql.Tx, user int64, game, method string, body Raw) (preferences, error) {
	var p preferences
	switch method {
	case http.MethodPatch:
		current, err := getPrefs(ctx, tx, user, game)
		if err != nil {
			return p, err
		}
		if err := current.apply(body); err != nil {
			return p, err
		}
		p = current
	case http.MethodPut:
		if strict(body, &p) != nil || !validMemory(p.Memory) {
			return p, errInput
		}
	default:
		return p, errInput
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO companion_preferences(user_id,game,memory,contribute)
		VALUES(?,?,?,?) ON CONFLICT(user_id,game) DO UPDATE SET memory=excluded.memory,contribute=excluded.contribute`,
		user, game, p.Memory, p.Contribute)
	return p, err
}
