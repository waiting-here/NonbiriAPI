package lifecycle

import (
	"encoding/json"
	"reflect"
	"sort"
	"testing"
)

func TestFrozenBoundsAndHeldObjectKinds(t *testing.T) {
	if SchemaVersion != 44 || CollectionLimit != 10_000 || MaxExportBytes != 16<<20 || WorkerBatchLimit != 100 {
		t.Fatalf("frozen bounds changed: schema=%d collection=%d bytes=%d batch=%d",
			SchemaVersion, CollectionLimit, MaxExportBytes, WorkerBatchLimit)
	}
	valid := []HeldObjectKind{
		HeldMaintenanceEvent,
		HeldReportCase,
		HeldAnnouncementAudit,
		HeldDonation,
		HeldRequestLog,
	}
	for _, kind := range valid {
		if !kind.Valid() {
			t.Fatalf("frozen hold kind %q rejected", kind)
		}
	}
	for _, kind := range []HeldObjectKind{"", "session", "ledger", "request_attempt"} {
		if kind.Valid() {
			t.Fatalf("unknown hold kind %q accepted", kind)
		}
	}
}

func TestExportDocumentHasClosedTopLevel(t *testing.T) {
	payload, err := json.Marshal(ExportDocument{GovernanceExport: GovernanceExport{LakeNotes: testLakeNotesExport()}})
	if err != nil {
		t.Fatalf("marshal export document: %v", err)
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(payload, &object); err != nil {
		t.Fatalf("decode export document: %v", err)
	}
	got := make([]string, 0, len(object))
	for key := range object {
		got = append(got, key)
	}
	sort.Strings(got)
	want := []string{
		"connections", "credentials", "credential_versions", "grants", "discovery_sources", "source_revisions", "binding_targets", "donation_uses", "native_service_evidence",
		"request_adaptations", "continuity", "fat_fish", "browser_associations",
		"limited_activities", "image_tasks", "inactivity", "lake_notes", "gacha", "appearance", "rewards", "attendance", "whale_haven",
		"game_onboarding_holds", "loans", "game_rankings", "penalties",
		"bidding", "likes", "steadycatch", "bluewhale", "gwent", "blackjack", "randomness",
		"caller_key", "catalog_pairs", "charity", "checkins", "game_onboarding", "credit_ledger", "donations", "endpoints",
		"fishing", "generated_at", "issues", "linklink", "log_summary", "models", "rps",
		"schema_version", "thursday", "usage", "user", "welfare_claims", "personal_automation", "steward_permissions",
	}
	sort.Strings(want)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("top-level export keys = %v, want %v", got, want)
	}
}

func TestExportEndpointAndDonationSchemasAreClosed(t *testing.T) {
	assertClosedJSONKeys(t, BrowserAssociationExport{}, "first_seen", "last_seen", "expires_at")
	assertClosedJSONKeys(t, PersonalAutomationBatchExport{}, "id", "kind", "target_id", "item_count", "created_at", "expires_at", "results")
	assertClosedJSONKeys(t, PersonalAutomationStepExport{Outcome: "imported", EndpointKeyID: "key", BindingID: "binding", Code: "code", Message: "message"}, "index", "status", "outcome", "endpoint_key_id", "binding_id", "code", "message")
	assertClosedJSONKeys(t, GovernanceExport{LakeNotes: testLakeNotesExport()}, "limited_activities", "image_tasks", "inactivity", "lake_notes", "gacha", "appearance", "rewards", "attendance", "whale_haven")
	assertClosedJSONKeys(t, testLakeNotesExport(), "rules_id", "profile_revision", "profile", "casts", "entries", "exchanges")
	assertClosedJSONKeys(t, ImageTaskExport{}, "id", "status", "n", "created_at", "dispatched_at", "completed_at", "billing_state", "charge", "refund", "actual_images")
	assertClosedJSONKeys(t, LimitedActivityExport{}, "wallet", "exchanges")
	assertClosedJSONKeys(t, InactivityExport{}, "activity", "runs", "participation")
	assertClosedJSONKeys(t, ParticipationDayExport{}, "date", "sources")
	assertClosedJSONKeys(t, LoanExport{}, "loan_id", "operation_id", "created_at", "principal", "a", "b", "nominal", "disbursed", "fee", "repayment", "interest", "general_before", "general_after", "game_before", "game_after")
	assertClosedJSONKeys(t, OnboardingExport{}, "game_key", "task_key", "award", "completed_at", "operation_id")
	assertClosedJSONKeys(t, OnboardingHoldExport{}, "id", "game_key", "task_key", "created_at")
	assertClosedJSONKeys(t, RankingExport{}, "statistics_start", "totals", "events")
	assertClosedJSONKeys(t, RankingTotalExport{}, "board", "window", "amount", "achieved_at")
	assertClosedJSONKeys(t, RankingEventExport{}, "game", "settled_at", "loss", "positive_profit")
	assertClosedJSONKeys(t, PenaltyExport{}, "id", "kind", "reason_code", "started_at", "ends_at", "ended_at", "state", "result", "actions")
	assertClosedJSONKeys(t, PenaltyActionExport{}, "action", "occurred_at", "reason_code", "previous_ends_at", "ends_at", "request_id", "operation_id")
	assertClosedJSONKeys(t, EndpointExport{},
		"id", "connector_type", "base_url", "origin", "note", "enabled", "created_at", "updated_at", "keys", "connection_id", "native_services", "rerank_format", "rerank_path")
	assertClosedJSONKeys(t, EndpointOriginExport{Kind: "custom"}, "kind")
	assertClosedJSONKeys(t, EndpointOriginExport{
		Kind: "mainstream", ChannelID: "mch_safe", Name: "Safe channel",
	}, "kind", "channel_id", "name")

	assertClosedJSONKeys(t, SessionHeaderExport{}, "name", "idle_seconds", "format")
	assertClosedJSONKeys(t, ModelExport{}, "session_headers", "auto_ignore_unsupported_parameters", "cloudflare_proxy_enabled", "model_types", "transport_rule", "role_policy", "id", "provider", "model", "full_name", "route_strategy", "silent_retry", "flatten_tool_calls", "created_at", "updated_at", "bindings")
	assertClosedJSONKeys(t, DonationExport{}, "owner_hidden_at",
		"id", "status", "description", "review_result", "keys", "created_at", "updated_at")
	assertClosedJSONKeys(t, DonationKeyExport{},
		"smart_backoff",
		"id", "endpoint_key_id", "display_head", "display_tail", "safe_source",
		"physical_enabled", "charity_state", "rate_limited_until", "limits", "usage", "token_reserve",
		"authorized_expires_at", "expires_at", "streak", "ended_reason", "recurring_limits", "model_limits", "review", "manual_models")
	assertClosedJSONKeys(t, DonationModelLimitExport{}, "historical_costs_partial", "upstream_model_id", "limits", "used", "reserved", "remaining", "unattributed_total_tokens", "tracking_started_at", "recurring_limits")
	assertClosedJSONKeys(t, ModelQuotaLimitsExport{}, "credits", "calls", "tokens", "input_tokens", "output_tokens")
	assertClosedJSONKeys(t, ModelQuotaAmountsExport{}, "credits", "calls", "tokens", "input_tokens", "output_tokens")
	assertClosedJSONKeys(t, DonationKeyReviewExport{}, "required", "revision", "material_available")
	assertClosedJSONKeys(t, DonationManualModelExport{}, "upstream_model_id", "display_name")
	assertClosedJSONKeys(t, RecurringLimitExport{}, "id", "mode", "interval", "alignment", "anchor_local", "time_zone", "week_starts_on", "metric", "limit", "used", "reserved", "remaining", "state", "period_start", "period_end", "next_transition_at")
	assertClosedJSONKeys(t, DonationSafeSourceExport{Kind: "custom"},
		"kind", "connector_type", "base_url")
	channelID, name := "mch_safe", "Safe channel"
	assertClosedJSONKeys(t, DonationSafeSourceExport{
		Kind: "mainstream", ConnectorType: "openai-compatible", BaseURL: "https://example.invalid",
		ChannelID: &channelID, Name: &name,
	}, "kind", "connector_type", "base_url", "channel_id", "name")
}

func assertClosedJSONKeys(t *testing.T, value any, want ...string) {
	t.Helper()
	payload, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(payload, &object); err != nil {
		t.Fatal(err)
	}
	got := make([]string, 0, len(object))
	for key := range object {
		got = append(got, key)
	}
	sort.Strings(got)
	sort.Strings(want)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("JSON keys = %v, want %v; payload=%s", got, want, payload)
	}
}
