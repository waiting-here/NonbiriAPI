package ddl

import _ "embed"

// RetireGatewayModelCapabilitiesSQL drops the retired Gateway policy tables and capture triggers.
const RetireGatewayModelCapabilitiesSQL = `
DROP TRIGGER management_capture_gateway_model_capabilities_insert;
DROP TRIGGER management_capture_gateway_model_capabilities_update;
DROP TRIGGER management_capture_gateway_model_capabilities_delete;
DROP TABLE gateway_model_capabilities;
DROP TABLE gateway_model_capabilities_state;
`

// WhaleHavenChazukeVisitSQL adds visit tracking for general-credit chazuke portions.
const WhaleHavenChazukeVisitSQL = `
ALTER TABLE whale_haven_visits ADD COLUMN chazuke_eaten_grams REAL NOT NULL DEFAULT 0 CHECK(chazuke_eaten_grams>=0);
`

//go:embed schema63.sql
var BlueWhaleSchema63SQL string

// RetentionIndexesSQL bounds reverse foreign key probes and completed discovery scans.
const RetentionIndexesSQL = `
CREATE INDEX idx_duel_slots_session ON game_duel_user_slots(session_id) WHERE session_id IS NOT NULL;
CREATE INDEX idx_image_tasks_upstream ON image_activity_tasks(upstream_revision) WHERE upstream_revision IS NOT NULL;
CREATE INDEX idx_image_tasks_model ON image_activity_tasks(model_id,model_revision) WHERE model_id IS NOT NULL;
CREATE INDEX idx_image_refresh_upstream ON image_model_refreshes(upstream_revision);
CREATE INDEX idx_image_refresh_completed ON image_model_refreshes(completed_at,operation_id) WHERE completed_at IS NOT NULL;
CREATE INDEX idx_image_snapshot_upstream ON image_capability_snapshots(upstream_revision);
`

//go:embed image_capabilities.sql
var ImageCapabilityStorageSQL string
