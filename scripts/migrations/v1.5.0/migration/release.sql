DROP TABLE schema_state;
CREATE TABLE schema_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 version INTEGER NOT NULL CHECK(version>=1),
 release TEXT NOT NULL
) STRICT;
INSERT INTO schema_state(id,version,release) VALUES(1,62,'v1.5.0');
