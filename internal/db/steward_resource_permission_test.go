package db

import (
	"database/sql"
	"testing"

	fixtureddl "github.com/waiting-here/NonbiriAPI/internal/dbtest/ddl"
)

func restoreSchema53LayoutForTest(t *testing.T, database *sql.DB) {
	t.Helper()
	hostileMustExec(t, database, fixtureddl.StewardCharityPermissionsSQL)
	assertRetainedManifest(t, database, fixtureddl.Schema53ManifestHash)
}
