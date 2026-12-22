package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/ddl"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/migration"
)

var expectedSourceSchemaVersions = []int{54, 55, 56, 59, 62, 63, 64, 65}

func TestArgumentErrorsDoNotReadOrExposeEnvironment(t *testing.T) {
	t.Setenv("NONBIRI_MASTER_KEY", "private-key-value")
	t.Setenv("NONBIRI_DB_PATH", "")
	for _, args := range [][]string{nil, {"--check", "--apply", "--database", "private-path"}, {"--check"}, {"--check", "--database", "private-path", "--timeout", "0"}, {"--unknown", "private-path"}, {"--check", "--resume-audit", "--database", "private-path"}, {"--apply", "--resume-audit", "--audit-config", "private-config", "--audit-seal", "private-seal", "--database", "private-path"}, {"--check", "--audit-seal", "private-seal", "--database", "private-path"}} {
		var output bytes.Buffer
		err := run(t.Context(), args, &output)
		if err == nil || strings.Contains(err.Error(), "private-") || output.Len() != 0 {
			t.Fatal("unsafe or accepted invalid arguments", err)
		}
	}
}

func TestSchemaInfoNeedsNoDatabaseOrSecretEnvironment(t *testing.T) {
	t.Setenv("NONBIRI_MASTER_KEY", "invalid-private-key")
	t.Setenv("NONBIRI_MASTER_KEY_FILE", "unavailable-private-file")
	t.Setenv("NONBIRI_DB_PATH", "unavailable-private-database")
	var output bytes.Buffer
	if err := run(t.Context(), []string{"--schema-info", "--json"}, &output); err != nil {
		t.Fatal(err)
	}
	var descriptor db.StorageSchemaDescriptor
	if err := json.Unmarshal(output.Bytes(), &descriptor); err != nil || descriptor.SchemaVersion != db.CurrentSchemaVersion || len(descriptor.OfflineConversions) != len(expectedSourceSchemaVersions) || descriptor.StartupPolicy != "exact" || descriptor.MinimumSchemaVersion != db.CurrentSchemaVersion {
		t.Fatal(descriptor, err)
	}
	if descriptor.DatabaseRelease != "v1.6.2" {
		t.Fatal("unexpected target release", descriptor.DatabaseRelease)
	}
	sources := []struct{ manifest, commit string }{
		{legacyddl.Schema54ManifestHash, "03456c51d7537e806fc1b4576fc7e9660dc3f696"},
		{legacyddl.Schema55ManifestHash, "b1700f25d7a73535af76cdd15c356d92eff0d8fd"},
		{legacyddl.Schema56ManifestHash, "1bb01bdb833396fdd25dc2229f3be6265c34bae5"},
		{legacyddl.Schema59ManifestHash, "e8df00e5c40fa60b0b06b2463d1a0cfadd182e2e"},
		{legacyddl.Schema62ManifestHash, "6ec2ebffc03e67200bc79dff68ad2a31944413cd"},
		{legacyddl.Schema63ManifestHash, "ec7af69af9f9c4ab428fbb65b4adccd403c21bb6"},
		{legacyddl.Schema64ManifestHash, "d9296f0d178d28807fb388356b714fc8f94007eb"},
		{legacyddl.Schema65ManifestHash, "a2ceef8cdf426cce6f2a026e652a4de441b6042c"},
	}
	for index, source := range descriptor.OfflineConversions {
		if source.SourceSchemaVersion != expectedSourceSchemaVersions[index] || source.SourceManifestHash != sources[index].manifest || source.SourceCommit != sources[index].commit || source.TargetSchemaVersion != db.CurrentSchemaVersion || source.Tool != "scripts/migrations/v1.6.2/migrate.sh" {
			t.Fatal("unexpected source descriptor", source)
		}
	}
	if strings.Contains(output.String(), "private-") {
		t.Fatal("environment appeared in schema metadata")
	}
	for _, args := range [][]string{{"--schema-info"}, {"--json"}, {"--schema-info", "--json", "--apply"}, {"--schema-info", "--json", "--check"}} {
		output.Reset()
		if err := run(t.Context(), args, &output); err == nil || output.Len() != 0 {
			t.Fatal("invalid metadata invocation accepted", args, err)
		}
	}
}

func TestCurrentDatabaseCommandNeedsOnlyEncryptionEnvironment(t *testing.T) {
	key := bytes.Repeat([]byte{0x23}, secret.MasterKeyBytes)
	vault, err := secret.New(key)
	if err != nil {
		t.Fatal(err)
	}
	defer vault.Close()
	path := filepath.Join(t.TempDir(), "current.sqlite")
	dbfixture.Materialize(t, path, vault)
	t.Setenv("NONBIRI_MASTER_KEY", base64.StdEncoding.EncodeToString(key))
	t.Setenv("NONBIRI_MASTER_KEY_FILE", "")
	t.Setenv("NONBIRI_DB_PATH", path)
	t.Setenv("NONBIRI_ADMIN_PASSWORD", "")
	t.Setenv("NONBIRI_DISCORD_CLIENT_ID", "")
	for _, mode := range []string{"--check", "--apply"} {
		var output bytes.Buffer
		var progress bytes.Buffer
		if err := runWithProgress(t.Context(), []string{mode}, &output, &progress); err != nil {
			t.Fatal(err)
		}
		var result migration.Result
		if err := json.Unmarshal(output.Bytes(), &result); err != nil || result.Status != "current" || result.SourceSchemaVersion != db.CurrentSchemaVersion || result.Tool != "scripts/migrations/v1.6.2/migrate.sh" || result.TargetSchemaVersion != db.CurrentSchemaVersion || result.TargetManifestHash != db.PinnedGenerationTwoManifestHash || !slices.Equal(result.SupportedSourceSchemaVersions, expectedSourceSchemaVersions) {
			t.Fatal(output.String(), err)
		}
		decoder := json.NewDecoder(&progress)
		var audit, target bool
		for {
			var event migration.Progress
			err := decoder.Decode(&event)
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil || event.Type != "upgrade_progress" {
				t.Fatal(event, err)
			}
			audit = audit || event.Phase == "audit"
			target = target || event.Phase == "target" && event.State == "completed"
		}
		if !target || audit != (mode == "--check") {
			t.Fatal("progress did not describe explicit audit scope", mode, audit, target)
		}
	}

	database, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = database.Exec("UPDATE credit_capacity SET reserved_future_rows=nbi_u128(1)"); err != nil {
		database.Close()
		t.Fatal(err)
	}
	if err = database.Close(); err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	err = run(t.Context(), []string{"--check"}, &output)
	if err == nil || !strings.Contains(err.Error(), "ledger and reservation audit") || strings.Contains(err.Error(), path) || output.Len() != 0 {
		t.Fatal("default CLI audit error", err)
	}
}
