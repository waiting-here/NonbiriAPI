package db

import (
	"database/sql"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	fixtureddl "github.com/waiting-here/NonbiriAPI/internal/dbtest/ddl"
)

func restoreSchema53LayoutForTest(t *testing.T, database *sql.DB) {
	t.Helper()
	dbtest.RestoreSchema54Fixture(t, database)
	hostileMustExec(t, database, fixtureddl.StewardCharityPermissionsSQL)
	assertRetainedManifest(t, database, fixtureddl.Schema53ManifestHash)
}
