package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// Copy each mode's last released band once, including explicit zeroes.
// Only an absent A8 key takes the original default for that mode.
type voyageRewards struct {
	mode, fallback string
}

var advancedVoyageRewards = [...]voyageRewards{
	{"express", "1000000"}, {"voyage", "5000000"}, {"endless", "1000000"},
}

func (r voyageRewards) key(level int) string {
	return fmt.Sprintf("game_bluewhale_%s_first_reward_a%d_milli", r.mode, level)
}

func (r voyageRewards) additions() [3]string {
	return [3]string{r.key(11), r.key(14), r.key(17)}
}

func projectAdvancedVoyageRewards(values map[string]string) error {
	for _, r := range advancedVoyageRewards {
		source := r.key(8)
		if _, ok := values[source]; !ok {
			values[source] = r.fallback
		}
		for _, key := range r.additions() {
			if _, ok := values[key]; ok {
				return errors.New("unexpected advanced Blue Whale setting in source")
			}
			values[key] = values[source]
		}
	}
	return nil
}

func migrateAdvancedVoyages(ctx context.Context, tx *sql.Tx) error {
	// Match schema 63 before adding closure_reason. No row or index changes
	// are needed to allow the new difficulty levels.
	if err := replaceReleasedChecks(ctx, tx,
		releasedTableChecks{"game_bluewhale_sessions", "b670e75e5161a10831f5d5cf8575fc01f2cf633847831b70135b36d777868e1f", [][2]string{
			{"challenge BETWEEN 0 AND 10", "challenge BETWEEN 0 AND 20"},
		}},
		releasedTableChecks{"game_bluewhale_bests", "7f6e3326ef1a7051baf319dd8eb39677d87b3feae839d9042cabb50a0a8b56a7", [][2]string{
			{"lane BETWEEN -1 AND 10", "lane BETWEEN -1 AND 20"},
			{"neg_challenge BETWEEN -10 AND 0", "neg_challenge BETWEEN -20 AND 0"},
		}},
	); err != nil {
		return err
	}
	for _, r := range advancedVoyageRewards {
		source := r.key(8)
		if _, err := tx.ExecContext(ctx, `INSERT INTO site_config(key,value,updated_at) VALUES(?,?,0)
 ON CONFLICT(key) DO NOTHING`, source, r.fallback); err != nil {
			return err
		}
		for _, key := range r.additions() {
			if _, err := tx.ExecContext(ctx, `INSERT INTO site_config(key,value,updated_at)
 SELECT ?,value,updated_at FROM site_config WHERE key=?`, key, source); err != nil {
				return err
			}
		}
	}
	return nil
}
