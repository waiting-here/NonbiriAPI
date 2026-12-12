package db

// DiscordAccessSchema stores only evidence needed for current access rules.
// User bans and their reason stay independent of membership status.
const DiscordAccessSchema = `
CREATE TABLE discord_access_checks (
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 facts TEXT NOT NULL CHECK(json_valid(facts) AND json_type(facts)='object'),
 status TEXT NOT NULL CHECK(status IN ('allow','frozen','unavailable')),
 checked_at INTEGER NOT NULL CHECK(checked_at>=0),
 next_check INTEGER NOT NULL CHECK(next_check>=0)
) STRICT;
CREATE VIEW discord_frozen_users AS
 SELECT d.user_id FROM discord_access_checks d JOIN users u ON u.id=d.user_id
 WHERE d.status<>'allow' AND u.is_admin=0 AND (u.discord_gate_policy='require' OR
  (u.discord_gate_policy='inherit' AND (SELECT value FROM site_config WHERE key='discord_registered_user_gate_exempt')='0'))
  AND (SELECT json_extract(NULLIF(value,''),'$.enforcement') FROM site_config WHERE key='discord_access_rules')='enforce'
  AND EXISTS (SELECT 1 FROM site_config s, json_each(NULLIF(s.value,''),'$.guilds') g
   WHERE s.key='discord_access_rules' AND json_extract(g.value,'$.mode') IN ('events','query'));
`
