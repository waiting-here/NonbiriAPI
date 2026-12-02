// Package migration converts registered, stopped databases to v1.5.0.
package migration

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.0/ddl"
)

const SourceCommit = "03456c51d7537e806fc1b4576fc7e9660dc3f696"
const SourceSchemaVersion = 54
const schema55Commit = "b1700f25d7a73535af76cdd15c356d92eff0d8fd"
const schema56Commit = "1bb01bdb833396fdd25dc2229f3be6265c34bae5"
const schema57Commit = "5a50687973b51f0709103a907836e96041ae89f6"
const schema58Commit = "b1472fa832167ff045a71ea3ee2878541757af10"
const schema59Commit = "e8df00e5c40fa60b0b06b2463d1a0cfadd182e2e"
const toolName = "scripts/migrations/v1.5.0/migrate.sh"
const targetSchema = 62
const targetRelease = "v1.5.0"
const targetManifest = "f67b4cb44752ca8c6243b2db47fc65fe3159b1c2f92b70bdf540356c0931ba56"

// ValidateBuild prevents this release-specific converter from stamping a newer checkout.
func ValidateBuild() error {
	if db.CurrentSchemaVersion != targetSchema || db.DatabaseRelease != targetRelease || db.PinnedGenerationTwoManifestHash != targetManifest {
		return errors.New("build the v1.5.0 offline migration from the matching v1.5.0 source tree")
	}
	return nil
}

type Options struct {
	Apply    bool
	Progress func(Progress)
}

type Result struct {
	Tool                          string `json:"tool"`
	TargetManifestHash            string `json:"target_manifest_hash"`
	SupportedSourceSchemaVersions []int  `json:"supported_source_schema_versions"`
	Status                        string `json:"status"`
	SourceSchemaVersion           int    `json:"source_schema_version"`
	TargetSchemaVersion           int    `json:"target_schema_version"`
}

var supportedSources = []db.OfflineConversionDescriptor{
	{Tool: toolName, SourceCommit: SourceCommit, SourceSchemaVersion: SourceSchemaVersion, SourceManifestHash: legacyddl.Schema54ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema55Commit, SourceSchemaVersion: 55, SourceManifestHash: legacyddl.Schema55ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema56Commit, SourceSchemaVersion: 56, SourceManifestHash: legacyddl.Schema56ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema57Commit, SourceSchemaVersion: 57, SourceManifestHash: legacyddl.Schema57ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema58Commit, SourceSchemaVersion: 58, SourceManifestHash: legacyddl.Schema58ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema59Commit, SourceSchemaVersion: 59, SourceManifestHash: legacyddl.Schema59ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: "6e64ff8fa34a8bd3a4719a62f5648e52616aa10f", SourceSchemaVersion: 60, SourceManifestHash: legacyddl.Schema60ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: "f87973e4fe76daf345bbec409e72389fca2425d4", SourceSchemaVersion: 61, SourceManifestHash: legacyddl.Schema61ManifestHash, TargetSchemaVersion: targetSchema},
}

func SchemaDescriptor() db.StorageSchemaDescriptor {
	descriptor := db.SchemaDescriptor()
	descriptor.OfflineConversions = slices.Clone(supportedSources)
	return descriptor
}

func Run(ctx context.Context, path string, vault *secret.Vault, options Options) (Result, error) {
	if err := ValidateBuild(); err != nil {
		return Result{}, err
	}
	if ctx == nil || vault == nil {
		return Result{}, errors.New("offline conversion context and encryption key are required")
	}
	ctx, stop := withProgress(ctx, db.CurrentSchemaVersion, options.Progress, 5*time.Second)
	defer stop()
	version, err := convertOffline(ctx, path, vault, options.Apply)
	if err != nil {
		return Result{}, err
	}
	status := "current"
	if version != db.CurrentSchemaVersion {
		status = "ready"
		if options.Apply {
			status = "converted"
		}
	}
	versions := make([]int, len(supportedSources))
	for i, source := range supportedSources {
		versions[i] = source.SourceSchemaVersion
	}
	return Result{Tool: toolName, TargetManifestHash: db.PinnedGenerationTwoManifestHash,
		SupportedSourceSchemaVersions: versions, Status: status,
		SourceSchemaVersion: version, TargetSchemaVersion: targetSchema}, nil
}
