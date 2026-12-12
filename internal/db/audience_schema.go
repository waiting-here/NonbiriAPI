package db

// AudienceSchema is installed on a new database or by the offline upgrader.
// A bit belongs to a slot, never to a Discord ID. Deleting an account removes
// only its lookup. AUTOINCREMENT prevents reassignment after the last deletion.
// The daily range is the leading key both for reports and for expiry.
const AudienceSchema = `
CREATE TABLE audience_clock (
 id INTEGER PRIMARY KEY CHECK(id=1),
 started_at INTEGER NOT NULL CHECK(started_at BETWEEN 0 AND 253402300799),
 offset_minutes INTEGER NOT NULL CHECK(offset_minutes BETWEEN -720 AND 840)
) STRICT;
CREATE TABLE audience_members (
 slot INTEGER PRIMARY KEY AUTOINCREMENT CHECK(slot>0),
 user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE audience_days (
 day_key INTEGER NOT NULL,
 band INTEGER NOT NULL CHECK(band>=0),
 source INTEGER NOT NULL CHECK(source>0),
 members INTEGER NOT NULL CHECK(members<>0),
 PRIMARY KEY(day_key,band,source)
) STRICT, WITHOUT ROWID;
`
