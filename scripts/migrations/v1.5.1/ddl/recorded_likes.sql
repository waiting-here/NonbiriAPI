CREATE TABLE game_likes_recorded_catalogs (
 game_key TEXT NOT NULL DEFAULT 'likes' CHECK(game_key='likes'),
 content_hash TEXT PRIMARY KEY,
 mode TEXT NOT NULL CHECK(mode IN ('quick','standard')),
 catalog_order INTEGER NOT NULL UNIQUE CHECK(catalog_order BETWEEN 0 AND 7),
 snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
 FOREIGN KEY(game_key,content_hash) REFERENCES game_duel_catalogs(game_key,content_hash) ON DELETE RESTRICT
) STRICT;
