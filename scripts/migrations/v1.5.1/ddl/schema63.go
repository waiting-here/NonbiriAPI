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
