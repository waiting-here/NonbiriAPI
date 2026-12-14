package db

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

func assertExactStartupRejection(t *testing.T, path string, vault *secret.Vault, actual *int) {
	t.Helper()
	before := snapshotBootstrapSources(t, path)
	// Shared memory coordinates WAL readers; durable main/WAL bytes must not change.
	before["-shm"] = bootstrapTestFileImage{}
	var stages []StartupStage
	trace := NewStartupTrace(time.Now(), func(progress StartupProgress) { stages = append(stages, progress.Stage) })
	opened, err := OpenContext(trace.Context(t.Context()), path, vault)
	if opened != nil {
		opened.Close()
		t.Fatal("mismatched source opened")
	}
	var rejected *StartupError
	if !errors.As(err, &rejected) || rejected.Kind != StartupSchemaMismatch {
		t.Fatal("wrong rejection", err)
	}
	guidance := "release-specific offline migration"
	if actual != nil && *actual == CurrentSchemaVersion {
		guidance = "database structure does not match this server; a version upgrade cannot repair this mismatch"
	}
	if rejected.Reason == "release_mismatch" {
		guidance = "database release does not match " + DatabaseRelease
	}
	if !strings.Contains(err.Error(), fmt.Sprintf("required schema %d", CurrentSchemaVersion)) || !strings.Contains(err.Error(), guidance) {
		t.Fatal("missing actionable schema guidance", err)
	}
	if actual != nil && (rejected.ActualSchemaVersion == nil || *rejected.ActualSchemaVersion != *actual || !strings.Contains(err.Error(), fmt.Sprintf("actual %d", *actual))) {
		t.Fatal("wrong actual schema", err)
	}
	for _, stage := range stages {
		if stage == StageSourceOpen || stage == StageSchemaInitialization || stage == StageDomainRecovery {
			t.Fatal("rejection reached mutation/recovery", stage)
		}
	}
	assertBootstrapSourcesUnchanged(t, path, before)
}

// Only the source layouts are shared. Each probe gets an independent file
// and closes its own writer before checking for changes to durable bytes.
func startupSourceCopy(t *testing.T, source *sql.DB) (*sql.DB, string) {
	t.Helper()
	path := bootstrapTestPath(t, "source.sqlite")
	hostileMustExec(t, source, "VACUUM INTO ?", path)
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	assertPrivateSQLiteTestImageFile(t, path)
	database, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	database.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = database.Close() })
	hostileMustExec(t, database, "PRAGMA foreign_keys=ON")
	return database, path
}

// Reconstruct each released layout once. Changes such as dropping a table
// happen outside t.Run so a subtest filter never changes the input layout.
func walkStartupLayouts(t *testing.T, database *sql.DB, visit func(int)) {
	t.Helper()
	dbtest.WalkReleasedSchemas(t, database, visit)
	for _, step := range []struct {
		version int
		restore func(*testing.T, *sql.DB)
	}{
		{53, restoreSchema53LayoutForTest},
		{52, restoreSchema52LayoutForTest},
		{51, restoreSchema51LayoutForTest},
		{50, restoreSchema50LayoutForTest},
		{49, restoreSchema49LayoutForTest},
		{44, restoreSchema44LayoutForTest},
		{43, restoreSchema43LayoutForTest},
		{42, restoreSchema42LayoutForTest},
		{41, restoreSchema41LayoutForTest},
		{40, restoreSchema40LayoutForTest},
		{39, restoreSchema39LayoutForTest},
		{38, restoreSchema38LayoutForTest},
		{37, dropCharityModelIndexesForTest},
		{36, restoreSchema36LayoutForTest},
		{35, restoreSchema35LayoutForTest},
		{34, restoreSchema34LayoutForTest},
		{33, restoreSchema33LayoutForTest},
	} {
		step.restore(t, database)
		hostileMustExec(t, database, "UPDATE schema_state SET version=?", step.version)
		visit(step.version)
	}
}

func TestExactStartupRejectsHistoricalAndNewerSchemasBeforeWriting(t *testing.T) {
	source := openTestStore(t, bootstrapTestPath(t, "history.sqlite"))
	vault := bootstrapTestVault(t)
	check := func(version int) {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			database, path := startupSourceCopy(t, source.DB())
			seedEndpointKeyHistory(t, database, vault, 'A')
			if err := database.Close(); err != nil {
				t.Fatal(err)
			}
			assertExactStartupRejection(t, path, vault, &version)
		})
	}
	// Also reject otherwise current layouts with only the version changed.
	for _, version := range []int{45, 46, 47, 48, 57, 58, 60, 61, CurrentSchemaVersion + 1} {
		hostileMustExec(t, source.DB(), "UPDATE schema_state SET version=?", version)
		check(version)
	}
	hostileMustExec(t, source.DB(), "UPDATE schema_state SET version=?", CurrentSchemaVersion)
	walkStartupLayouts(t, source.DB(), check)
}

func TestExactStartupRejectsUnknownOrModifiedHistoricalSources(t *testing.T) {
	source := openTestStore(t, bootstrapTestPath(t, "history.sqlite"))
	walkStartupLayouts(t, source.DB(), func(int) {})
	vault := bootstrapTestVault(t)
	for _, tc := range []struct {
		change  string
		version int
	}{
		{"UPDATE schema_state SET version=36", 36},
		{"UPDATE schema_state SET version=32", 32},
		{"DROP INDEX idx_users_created", 33},
		{"CREATE INDEX unexpected_index ON users(username)", 33},
	} {
		t.Run(tc.change, func(t *testing.T) {
			database, path := startupSourceCopy(t, source.DB())
			hostileMustExec(t, database, tc.change)
			if err := database.Close(); err != nil {
				t.Fatal(err)
			}
			assertExactStartupRejection(t, path, vault, &tc.version)
		})
	}
}

func TestExactStartupRejectsWALVersionWithoutCheckpointOrRecovery(t *testing.T) {
	path, vault := bootstrapTestPath(t, "wal-version.sqlite"), bootstrapTestVault(t)
	current, err := Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	if err = current.Close(); err != nil {
		t.Fatal(err)
	}
	writer, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	hostileMustExec(t, writer, "PRAGMA wal_autocheckpoint=0")
	hostileMustExec(t, writer, "UPDATE schema_state SET version=36")
	version := 36
	assertExactStartupRejection(t, path, vault, &version)
	var remaining int
	if err = writer.QueryRow("SELECT version FROM schema_state").Scan(&remaining); err != nil || remaining != 36 {
		t.Fatal(remaining, err)
	}
}

func TestExactStartupRejectsUnknownAndPartialCurrentSchemas(t *testing.T) {
	for _, change := range []string{"DROP TABLE schema_state", "DELETE FROM schema_state", "DROP INDEX idx_users_created", "UPDATE schema_state SET release='v1.5.0'"} {
		t.Run(change, func(t *testing.T) {
			path, vault := bootstrapTestPath(t, "partial.sqlite"), bootstrapTestVault(t)
			source, err := Open(path, vault)
			if err != nil {
				t.Fatal(err)
			}
			hostileMustExec(t, source.DB(), change)
			if err = source.Close(); err != nil {
				t.Fatal(err)
			}
			var actual *int
			if change == "DROP INDEX idx_users_created" || strings.HasPrefix(change, "UPDATE") {
				version := CurrentSchemaVersion
				actual = &version
			}
			assertExactStartupRejection(t, path, vault, actual)
			if strings.HasPrefix(change, "UPDATE") {
				before := snapshotBootstrapSources(t, path)
				before["-shm"] = bootstrapTestFileImage{}
				err = VerifyContext(t.Context(), path, vault, nil)
				var mismatch *StartupError
				if !errors.As(err, &mismatch) || mismatch.Reason != "release_mismatch" {
					t.Fatal("offline verification accepted the wrong release", err)
				}
				assertBootstrapSourcesUnchanged(t, path, before)
			}
		})
	}
}
