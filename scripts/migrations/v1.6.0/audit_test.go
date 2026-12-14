package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.0/migration"
)

func auditCommands(dir string) []string {
	return []string{"--check", "--resume-audit", "--database", filepath.Join(dir, "source.sqlite"), "--audit-config", filepath.Join(dir, "admin.env"), "--audit-seal", filepath.Join(dir, "custody.json")}
}

type stopOnForeignKeys struct{}

func (stopOnForeignKeys) Write(b []byte) (int, error) {
	var p migration.Progress
	if err := json.Unmarshal(b, &p); err != nil {
		return 0, err
	}
	if p.Step == "foreign_keys" && p.State == "started" {
		os.Exit(77)
	}
	return len(b), nil
}

// This subprocess can die without driver cleanup, just as a killed audit (or
// stopped source writer leaving committed WAL frames) would in maintenance.
func TestAuditSubprocess(t *testing.T) {
	dir := os.Getenv("NONBIRI_TEST_AUDIT_DIR")
	if dir == "" {
		t.Skip("subprocess helper")
	}
	args := auditCommands(dir)
	switch os.Getenv("NONBIRI_TEST_AUDIT_ACTION") {
	case "interrupt":
		if err := runWithProgress(t.Context(), args, io.Discard, stopOnForeignKeys{}); err != nil {
			t.Fatal(err)
		}
		t.Fatal("missing interrupted step")
	case "check":
		os.Args = append([]string{os.Args[0]}, args...)
		main()
		os.Exit(0)
	case "valid_wal", "ledger_error_wal":
		d, err := sql.Open("sqlite", filepath.Join(dir, "source.sqlite"))
		if err != nil {
			t.Fatal(err)
		}
		d.SetMaxOpenConns(1)
		for _, stmt := range []string{"PRAGMA journal_mode=WAL", "PRAGMA wal_autocheckpoint=0", "UPDATE credit_capacity SET reserved_future_rows=nbi_u128(1)"} {
			if _, err := d.Exec(stmt); err != nil {
				t.Fatal(err)
			}
		}
		if os.Getenv("NONBIRI_TEST_AUDIT_ACTION") == "valid_wal" {
			if _, err := d.Exec("UPDATE credit_capacity SET reserved_future_rows=zeroblob(16)"); err != nil {
				t.Fatal(err)
			}
		}
		os.Exit(0)
	default:
		t.Fatal("unknown fixture operation")
	}
}

func TestResumeAuditInterruptedCLIAndChangedInputs(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "source.sqlite")
	key := bytes.Repeat([]byte{0x23}, secret.MasterKeyBytes)
	vault, err := secret.New(key)
	if err != nil {
		t.Fatal(err)
	}
	defer vault.Close()
	t.Setenv("NONBIRI_MASTER_KEY", base64.StdEncoding.EncodeToString(key))
	t.Setenv("NONBIRI_MASTER_KEY_FILE", "")
	dbfixture.Materialize(t, path, vault)
	d, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	dbtest.RestoreSchema63Fixture(t, d)
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}

	write := func(path string, data []byte) {
		t.Helper()
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path string) []byte {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	cfg, seal := filepath.Join(dir, "admin.env"), filepath.Join(dir, "custody.json")
	write(cfg, []byte("synthetic-config-A"))
	write(seal, []byte("synthetic-seal-A"))
	t.Setenv("NONBIRI_TEST_AUDIT_DIR", dir)
	executable := os.Args[0]
	child := func(action string, expected int) (string, string) {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), executable, "-test.run=^TestAuditSubprocess$")
		cmd.Env = append(os.Environ(), "NONBIRI_TEST_AUDIT_ACTION="+action)
		var out, progress bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &progress
		err := cmd.Run()
		if err != nil {
			var status *exec.ExitError
			if !errors.As(err, &status) || status.ExitCode() != expected {
				t.Fatalf("%s: %v, %s %s", action, err, out.Bytes(), progress.Bytes())
			}
		} else if expected != 0 {
			t.Fatalf("%s unexpectedly finished", action)
		}
		return out.String(), progress.String()
	}
	child("valid_wal", 0)
	if len(read(path+"-wal")) == 0 {
		t.Fatal("fixture produced no WAL")
	}
	mainHash := sha256.Sum256(read(path))
	// The first audit opens a WAL database without the previous process' SHM.
	if err := os.Remove(path + "-shm"); err != nil {
		t.Fatal(err)
	}
	child("interrupt", 77)
	receipt := path + ".v160-audit.json"
	part := read(receipt)
	if !bytes.Contains(part, []byte("sqlite_quick_check")) || bytes.Contains(part, []byte("foreign_keys")) {
		t.Fatalf("wrong durable boundary: %s", part)
	}
	if err := os.Remove(path + "-shm"); err != nil {
		t.Fatal(err)
	}
	// Even a successful query must leave no receipt if a supporting file
	// changes between its start and publication.
	options := migration.Options{AuditConfig: cfg, AuditSeal: seal, Progress: func(p migration.Progress) {
		if p.Step == "foreign_keys" && p.State == "started" {
			write(seal, []byte("changed-in-flight"))
		}
	}}
	if _, err := migration.Run(t.Context(), path, vault, options); err == nil || !strings.Contains(err.Error(), "changed") || !bytes.Equal(read(receipt), part) {
		t.Fatal("in-flight input change was accepted", err)
	}
	write(seal, []byte("synthetic-seal-A"))
	out, progress := child("check", 0)
	var result migration.Result
	if json.Unmarshal([]byte(out), &result) != nil || result.Status != "ready" || result.SourceSchemaVersion != 63 || len(result.AuditIdentity) != 64 {
		t.Fatal(out)
	}
	steps := func(events string) (reused, completed []string) {
		t.Helper()
		decoder := json.NewDecoder(strings.NewReader(events))
		for {
			var p migration.Progress
			err := decoder.Decode(&p)
			if errors.Is(err, io.EOF) {
				return reused, completed
			}
			if err != nil {
				t.Fatal(err)
			}
			if p.State == "reused" {
				reused = append(reused, p.Step)
			}
			if p.Step != "" && p.State == "completed" {
				completed = append(completed, p.Step)
			}
		}
	}
	reused, completed := steps(progress)
	if !slices.Equal(reused, []string{"stored_credentials", "sqlite_quick_check"}) || !slices.Equal(completed, []string{
		"foreign_keys", "ledger_reservations", "donation_receipts", "saved_games", "source_controls",
	}) {
		t.Fatal(reused, completed)
	}
	full := read(receipt)
	// A restart after the last step must not scan the cast history a second time.
	_, replay := child("check", 0)
	replayed, repeated := steps(replay)
	if !slices.Equal(replayed, slices.Concat(reused, completed)) || len(repeated) != 0 || !bytes.Equal(read(receipt), full) {
		t.Fatal("completed audit was not fully reused", replayed, repeated)
	}
	if bytes.Contains(full, []byte("synthetic-config")) || bytes.Contains(full, []byte(os.Getenv("NONBIRI_MASTER_KEY"))) {
		t.Fatal("secret-bearing input recorded")
	}
	fail := func(t *testing.T) {
		t.Helper()
		var output, events bytes.Buffer
		err := runWithProgress(t.Context(), auditCommands(dir), &output, &events)
		if err == nil || output.Len() != 0 || strings.Contains(events.String(), `"reused"`) || strings.Contains(err.Error(), dir) {
			t.Fatal(err, output.String(), events.String())
		}
	}
	for _, file := range []string{cfg, seal} {
		orig := read(file)
		write(file, bytes.ReplaceAll(orig, []byte("A"), []byte("B")))
		fail(t)
		write(file, orig)
	}
	t.Run("different master key", func(t *testing.T) {
		t.Setenv("NONBIRI_MASTER_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0xA3}, 32)))
		fail(t)
	})
	for _, bad := range [][]byte{bytes.Replace(full, []byte("stored_credentials"), []byte("skipped_credential"), 1), full[:len(full)/2]} {
		write(receipt, bad)
		fail(t)
	}
	write(receipt, full)
	// The OS loader accepts the same test executable with a trailing byte.
	// Its different tool digest alone must invalidate the otherwise valid receipt.
	executable = filepath.Join(dir, "other-tool.exe")
	func() {
		src, err := os.Open(os.Args[0])
		if err != nil {
			t.Fatal(err)
		}
		defer src.Close()
		dst, err := os.OpenFile(executable, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
		if err != nil {
			t.Fatal(err)
		}
		defer dst.Close()
		if _, err = io.Copy(dst, src); err != nil {
			t.Fatal(err)
		}
		if _, err = dst.Write([]byte{0}); err != nil {
			t.Fatal(err)
		}
	}()
	out, progress = child("check", 1)
	if out != "" || !strings.Contains(progress, "different inputs") || strings.Contains(progress, `"reused"`) {
		t.Fatal(out, progress)
	}
	executable = os.Args[0]
	// Holding the old main hash constant leaves only the new committed WAL
	// frame to distinguish an invalid historical ledger from the ready source.
	child("ledger_error_wal", 0)
	if sha256.Sum256(read(path)) != mainHash {
		t.Fatal("fixture changed main file")
	}
	fail(t)
	if err := run(t.Context(), []string{"--check", "--database", path}, io.Discard); err == nil || !strings.Contains(err.Error(), "ledger and reservation audit") {
		t.Fatal(err)
	}
	// A valid second main file using the same master key and configuration
	// also cannot inherit the previous source's successful items.
	second := filepath.Join(t.TempDir(), "other.sqlite")
	dbfixture.Materialize(t, second, vault)
	args := auditCommands(dir)
	args[3] = second
	write(second+".v160-audit.json", full)
	if err := run(t.Context(), args, io.Discard); err == nil || !strings.Contains(err.Error(), "different inputs") {
		t.Fatal(err)
	}
}
