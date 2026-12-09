package connectionstore

import (
	"strings"
	"testing"
)

func TestGrantQueriesBoundAuthorizationMaterialization(t *testing.T) {
	database := OpenConnectionFixtureDatabase(t)
	for _, test := range []struct {
		name  string
		query string
		args  []any
	}{
		{"self", selfGrantsQuery("?,?"), []any{1, 2, 1, 1, 2}},
		{"approved", approvedUsesQuery("?,?", ""), []any{1, 2, 1, 2}},
		{"catalog pending", discoveryUsesQuery("?,?", false), []any{1, 2, 1, 2}},
		{"catalog approved", discoveryUsesQuery("?,?", true), []any{1, 2, 1, 2}},
		{"approved service", approvedUsesQuery("?,?", " AND u.native_service_bit=?"), []any{1, 2, 1, 2, 1}},
	} {
		t.Run(test.name, func(t *testing.T) {
			rows, err := database.QueryContext(t.Context(), "EXPLAIN QUERY PLAN "+test.query, test.args...)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			bounded, scanned := false, false
			var plan []string
			for rows.Next() {
				var id, parent, unused int
				var detail string
				if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
					t.Fatal(err)
				}
				bounded = bounded || strings.HasPrefix(detail, "SEARCH g USING INTEGER PRIMARY KEY (rowid=?)")
				scanned = scanned || detail == "SCAN g" || strings.HasPrefix(detail, "SCAN g ")
				plan = append(plan, detail)
			}
			if err := rows.Err(); err != nil {
				t.Fatal(err)
			}
			if !bounded || scanned {
				t.Fatalf("authorization lookup must not visit unrelated grant history: %v", plan)
			}
		})
	}
}
