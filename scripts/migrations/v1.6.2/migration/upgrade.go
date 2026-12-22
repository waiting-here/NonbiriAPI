// Package migration converts registered, stopped databases to v1.6.2.
package migration

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/ddl"
)

const SourceCommit = "03456c51d7537e806fc1b4576fc7e9660dc3f696"
const SourceSchemaVersion = 54
const schema55Commit = "b1700f25d7a73535af76cdd15c356d92eff0d8fd"
const schema56Commit = "1bb01bdb833396fdd25dc2229f3be6265c34bae5"
const schema59Commit = "e8df00e5c40fa60b0b06b2463d1a0cfadd182e2e"
const schema62Commit = "6ec2ebffc03e67200bc79dff68ad2a31944413cd"
const schema63Commit = "ec7af69af9f9c4ab428fbb65b4adccd403c21bb6"
const schema64Commit = "d9296f0d178d28807fb388356b714fc8f94007eb"
const schema65Commit = "a2ceef8cdf426cce6f2a026e652a4de441b6042c"
const toolName = "scripts/migrations/v1.6.2/migrate.sh"
const targetSchema = 66
const targetRelease = "v1.6.2"
const targetManifest = "171e9e930f01d3650a728f7efe3e9e187d25b2a66009be05c8af5996cbef739c"

// ValidateBuild prevents this release-specific converter from stamping a newer checkout.
func ValidateBuild() error {
	if db.CurrentSchemaVersion != targetSchema || db.DatabaseRelease != targetRelease || db.PinnedGenerationTwoManifestHash != targetManifest {
		return errors.New("build the v1.6.2 offline migration from the matching v1.6.2 source tree")
	}
	return nil
}

type Options struct {
	AuditConfig, AuditSeal string
	Apply                  bool
	Progress               func(Progress)
}

type Result struct {
	FatFishReset                  *FatFishReset `json:"fat_fish_reset,omitempty"`
	AuditIdentity                 string        `json:"audit_identity,omitempty"`
	GatewayChanges                []string      `json:"gateway_changes,omitempty"`
	Tool                          string        `json:"tool"`
	TargetManifestHash            string        `json:"target_manifest_hash"`
	SupportedSourceSchemaVersions []int         `json:"supported_source_schema_versions"`
	Status                        string        `json:"status"`
	SourceSchemaVersion           int           `json:"source_schema_version"`
	TargetSchemaVersion           int           `json:"target_schema_version"`
}

var supportedSources = []db.OfflineConversionDescriptor{
	{Tool: toolName, SourceCommit: SourceCommit, SourceSchemaVersion: SourceSchemaVersion, SourceManifestHash: legacyddl.Schema54ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema55Commit, SourceSchemaVersion: 55, SourceManifestHash: legacyddl.Schema55ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema56Commit, SourceSchemaVersion: 56, SourceManifestHash: legacyddl.Schema56ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema59Commit, SourceSchemaVersion: 59, SourceManifestHash: legacyddl.Schema59ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema62Commit, SourceSchemaVersion: 62, SourceManifestHash: legacyddl.Schema62ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema63Commit, SourceSchemaVersion: 63, SourceManifestHash: legacyddl.Schema63ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema64Commit, SourceSchemaVersion: 64, SourceManifestHash: legacyddl.Schema64ManifestHash, TargetSchemaVersion: targetSchema},
	{Tool: toolName, SourceCommit: schema65Commit, SourceSchemaVersion: 65, SourceManifestHash: legacyddl.Schema65ManifestHash, TargetSchemaVersion: targetSchema},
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
	if (options.AuditConfig == "") != (options.AuditSeal == "") || options.Apply && options.AuditConfig != "" {
		return Result{}, errors.New("checkpointed audits require check mode, deployment configuration and custody receipt")
	}
	var checkpoint *auditCheckpoint
	if options.AuditConfig != "" {
		checkpoint = &auditCheckpoint{path: path + ".v162-audit.json", config: options.AuditConfig, seal: options.AuditSeal}
		defer checkpoint.close()
	}
	var report Result
	version, err := convertOffline(ctx, path, vault, options.Apply, &report, checkpoint)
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
	var auditIdentity string
	if checkpoint != nil {
		auditIdentity = checkpoint.receipt.Identity
	}
	report.AuditIdentity, report.Tool, report.Status = auditIdentity, toolName, status
	report.TargetManifestHash = db.PinnedGenerationTwoManifestHash
	report.SupportedSourceSchemaVersions = versions
	report.SourceSchemaVersion, report.TargetSchemaVersion = version, targetSchema
	return report, nil
}
