package charityrouting

// A Discord freeze pauses supply even for a donor protected from inactivity cleanup.
// decisionNow is a repository-owned SQL expression, never request input.
func donorAvailableSQL(decisionNow string) string {
	return `EXISTS(SELECT 1 FROM users donor WHERE donor.id=d.user_id
 AND NOT EXISTS(SELECT 1 FROM discord_frozen_users f WHERE f.user_id=donor.id)
 AND (donor.is_banned=0 OR donor.banned_until<=` + decisionNow + ` OR (donor.banned_until IS NULL AND donor.ban_kind='protective_inactivity')))`
}
