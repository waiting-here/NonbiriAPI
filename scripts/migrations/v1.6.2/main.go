package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/config"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/migration"
)

func run(ctx context.Context, args []string, output io.Writer) error {
	return runWithProgress(ctx, args, output, io.Discard)
}

func runWithProgress(ctx context.Context, args []string, output, progress io.Writer) error {
	if err := migration.ValidateBuild(); err != nil {
		return err
	}
	flags := flag.NewFlagSet("scripts/migrations/v1.6.2/migrate.sh", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	schemaInfo := flags.Bool("schema-info", false, "print compiled conversion identities")
	jsonOutput := flags.Bool("json", false, "print JSON metadata")
	check := flags.Bool("check", false, "audit the stopped database without writing")
	resume := flags.Bool("resume-audit", false, "checkpoint checks on a private stopped copy")
	configPath := flags.String("audit-config", "", "matching deployment configuration file")
	sealPath := flags.String("audit-seal", "", "verified custody receipt for the complete recovery set")
	apply := flags.Bool("apply", false, "convert the stopped database using the existing recovery snapshot")
	path := flags.String("database", os.Getenv("NONBIRI_DB_PATH"), "database file")
	timeout := flags.Duration("timeout", 30*time.Minute, "conversion deadline")
	if err := flags.Parse(args); err != nil {
		return errors.New("invalid conversion arguments")
	}
	if *resume && (!*check || *apply || *configPath == "" || *sealPath == "") || !*resume && (*configPath != "" || *sealPath != "") {
		return errors.New("--resume-audit requires --check, --audit-config FILE and --audit-seal FILE")
	}
	if *schemaInfo {
		if !*jsonOutput || *check || *apply || flags.NArg() != 0 {
			return errors.New("usage: scripts/migrations/v1.6.2/migrate.sh --schema-info --json")
		}
		return json.NewEncoder(output).Encode(migration.SchemaDescriptor())
	}
	if *jsonOutput {
		return errors.New("--json requires --schema-info")
	}
	if *check == *apply || *path == "" || flags.NArg() != 0 || *timeout <= 0 {
		return errors.New("usage: scripts/migrations/v1.6.2/migrate.sh {--check|--apply} --database FILE [--timeout 30m]")
	}
	vault, err := config.LoadSecretVault()
	if err != nil {
		return err
	}
	defer vault.Close()
	ctx, cancel := context.WithTimeout(ctx, *timeout)
	defer cancel()
	encoder := json.NewEncoder(progress)
	result, err := migration.Run(ctx, *path, vault, migration.Options{Apply: *apply, AuditConfig: *configPath, AuditSeal: *sealPath, Progress: func(event migration.Progress) {
		// Losing a progress reader does not cancel the owned conversion.
		_ = encoder.Encode(event)
	}})
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(result)
}

func main() {
	// Writes to a disconnected stderr pipe must return errors instead of
	// terminating the conversion before its transaction completes.
	signal.Ignore(syscall.SIGPIPE)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := runWithProgress(ctx, os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
