package db

import (
	"database/sql"
	"strings"
	"testing"

	fixtureddl "github.com/waiting-here/NonbiriAPI/internal/dbtest/ddl"
)

func restoreSchema51LayoutForTest(t *testing.T, database *sql.DB) {
	t.Helper()
	restoreSchema52LayoutForTest(t, database)
	_, view, _ := strings.Cut(fixtureddl.ServiceKeyScopeSQL, "DROP VIEW charity_model_catalog;")
	hostileMustExec(t, database, "DROP VIEW charity_model_catalog;"+view)
	assertRetainedManifest(t, database, fixtureddl.Schema51ManifestHash)
}
