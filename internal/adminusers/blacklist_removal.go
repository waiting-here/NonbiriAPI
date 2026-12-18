package adminusers

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"strconv"
)

// Apply only after pagination. The count includes backdated additions. The
// event key distinguishes a new entry even when the row ID, time and reason
// all match a removed entry. Never send the key itself to clients.
const blacklistVersionColumns = `
 (SELECT count(*) FROM discord_blacklist_events e WHERE e.discord_id=b.discord_id),
 COALESCE((SELECT e.operation_key FROM discord_blacklist_events e
           WHERE e.discord_id=b.discord_id ORDER BY e.created_at DESC,e.id DESC LIMIT 1),'')`

func (b *BlacklistEntry) setRemovalVersion(count int64, last string) {
	b.EventCount = strconv.FormatInt(count, 10)
	// Neither the Discord ID nor a normalized note can contain a NUL.
	h := sha256.Sum256([]byte(b.DiscordID + "\x00" + strconv.FormatInt(b.CreatedAt, 10) + "\x00" + b.EventCount + "\x00" + b.Reason + "\x00" + last))
	b.Version = hex.EncodeToString(h[:])
}

func checkBlacklistRemoval(ctx context.Context, tx *sql.Tx, id, expected string) error {
	b := BlacklistEntry{DiscordID: id}
	var count int64
	var last string
	err := tx.QueryRowContext(ctx, `SELECT b.reason,b.created_at,`+blacklistVersionColumns+`
 FROM discord_blacklist b WHERE b.discord_id=?`, id).Scan(&b.Reason, &b.CreatedAt, &count, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrConflict
	}
	if err != nil {
		return classifyDatabaseError("check blacklist entry", err)
	}
	b.setRemovalVersion(count, last)
	if b.Version != expected {
		return ErrConflict
	}
	return nil
}
