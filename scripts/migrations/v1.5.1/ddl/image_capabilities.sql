CREATE TEMP TABLE saved_image_policies AS SELECT * FROM image_model_revision_policies;
DROP TABLE image_model_revision_policies;
ALTER TABLE image_model_capability_revisions RENAME TO old_image_capabilities;
CREATE TABLE image_model_capability_revisions (
 model_id TEXT NOT NULL REFERENCES image_activity_models(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL CHECK(revision>0),
 schema_version INTEGER NOT NULL DEFAULT 2 CHECK(schema_version=2),
 readiness TEXT NOT NULL CHECK(readiness IN ('legacy','pending','ready')),
 source_json TEXT NOT NULL CHECK(json_valid(source_json) AND json_type(source_json)='object' AND length(CAST(source_json AS BLOB))<=262144),
 manual_json TEXT NOT NULL CHECK(json_valid(manual_json) AND json_type(manual_json)='object' AND length(CAST(manual_json AS BLOB))<=262144),
 effective_json TEXT NOT NULL CHECK(json_valid(effective_json) AND json_type(effective_json)='object' AND length(CAST(effective_json AS BLOB))<=262144),
 candidate_hash BLOB CHECK(candidate_hash IS NULL OR length(candidate_hash)=32),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 PRIMARY KEY(model_id,revision)
) STRICT;
INSERT INTO image_model_capability_revisions
 (model_id,revision,readiness,source_json,manual_json,effective_json,candidate_hash,created_at)
 SELECT model_id,revision,readiness,source_json,manual_json,effective_json,candidate_hash,created_at
 FROM old_image_capabilities;
DROP TABLE old_image_capabilities;
