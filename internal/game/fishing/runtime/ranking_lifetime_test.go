package runtime

import (
	"database/sql"
	"reflect"
	"strings"
	"testing"
)

// Rank every eligible angler independently of the two ordered page queries.
const windowLifetimeRankingSQL = `WITH ranked AS (
SELECT b.user_id,b.species_key,b.size_cm,CASE WHEN l.kind='blue' THEN l.length_cm END AS blue_length,CASE WHEN l.kind='milk' THEN l.length_cm END AS milk_length,ROW_NUMBER() OVER(
ORDER BY length(COALESCE(l.length_cm,CAST(b.size_cm AS TEXT))) DESC,
COALESCE(l.length_cm,CAST(b.size_cm AS TEXT)) COLLATE BINARY DESC,b.caught_at ASC,b.public_tie_key ASC) AS rank
FROM game_fishing_best b LEFT JOIN game_fishing_best_lengths l ON l.user_id=b.user_id
WHERE b.user_id NOT IN (SELECT id FROM users WHERE is_admin=1))` + projectRankedAnglers

func lifetimeRankingFixture(t *testing.T, anglers int) *sql.DB {
	t.Helper()
	database := recentRankingQueryFixture(t, anglers, 0)
	_, err := database.Exec(`
ALTER TABLE game_fishing_best ADD COLUMN size_cm INTEGER;
ALTER TABLE game_fishing_best ADD COLUMN species_key TEXT;
ALTER TABLE game_fishing_best ADD COLUMN caught_at INTEGER;
CREATE INDEX idx_game_fishing_best_rank ON game_fishing_best(size_cm DESC,caught_at,public_tie_key);
CREATE TABLE game_fishing_best_lengths(user_id INTEGER PRIMARY KEY,kind TEXT,length_cm TEXT);
CREATE INDEX idx_fishing_best_lengths_rank ON game_fishing_best_lengths(length(length_cm) DESC,length_cm DESC,user_id);
UPDATE game_fishing_best SET size_cm=CASE WHEN user_id%4=0 THEN 200 ELSE 100+user_id%5 END,
 species_key='koi',caught_at=2000000000-user_id%3,public_tie_key=CAST(printf('%032d',100000-user_id) AS BLOB);
INSERT INTO users VALUES(100001,0,0,NULL,1,'nonplayer','','','','');`)
	if err != nil {
		t.Fatal(err)
	}
	return database
}

func TestLifetimeLengthPageAndCallerMatchFullRanking(t *testing.T) {
	const anglers = 64
	database := lifetimeRankingFixture(t, anglers)
	for _, extended := range []int{0, 1, 19, 20, 21, anglers - 1} {
		if _, err := database.Exec("DELETE FROM game_fishing_best_lengths"); err != nil {
			t.Fatal(err)
		}
		_, err := database.Exec(`INSERT INTO game_fishing_best_lengths
 SELECT user_id,CASE WHEN user_id%2=0 THEN 'blue' ELSE 'milk' END,
 CASE user_id%5 WHEN 0 THEN '999' WHEN 1 THEN '1000' WHEN 3 THEN ? ELSE '201' END
 FROM game_fishing_best WHERE user_id<>2 ORDER BY user_id LIMIT ?`, strings.Repeat("9", 128), extended)
		if err != nil {
			t.Fatal(err)
		}
		// The administrator occupies both kinds of excluded row across the cases.
		if extended%2 == 1 {
			if _, err := database.Exec("INSERT INTO game_fishing_best_lengths VALUES(2,'blue',?)", strings.Repeat("9", 128)); err != nil {
				t.Fatal(err)
			}
		}
		tx, err := database.BeginTx(t.Context(), &sql.TxOptions{ReadOnly: true})
		if err != nil {
			t.Fatal(err)
		}
		for i := 1; i <= anglers+1; i++ {
			id := int64(i)
			if i > anglers {
				id = 100001
			}
			rows, err := tx.QueryContext(t.Context(), windowLifetimeRankingSQL, fixtureNow, id)
			want, err := scanLengthLeaderboard(rows, err, id, "single", nil)
			if err != nil {
				t.Fatal(err)
			}
			got, err := querySingleLeaderboard(t.Context(), tx, id, fixtureNow)
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("extended=%d user=%d got=%+v want=%+v err=%v", extended, id, got, want, err)
			}
		}
		if err := tx.Rollback(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestLifetimeLengthReadsBothRankIndexes(t *testing.T) {
	database := lifetimeRankingFixture(t, 2500)
	if _, err := database.Exec(`INSERT INTO game_fishing_best_lengths SELECT user_id,'blue',CAST(201+user_id AS TEXT) FROM game_fishing_best WHERE user_id%5=0; ANALYZE`); err != nil {
		t.Fatal(err)
	}
	rows, err := database.QueryContext(t.Context(), "EXPLAIN QUERY PLAN "+singleLeaderboardSQL, 1, fixtureNow, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	for _, index := range []string{"idx_fishing_best_lengths_rank", "idx_game_fishing_best_rank"} {
		if !strings.Contains(strings.Join(plan, "\n"), index) {
			t.Fatalf("missing %s in %v", index, plan)
		}
	}
}
