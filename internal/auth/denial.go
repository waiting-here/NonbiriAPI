package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/blacklist"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/textprivacy"
)

const DenialCookieName = "nb_access_denied"
const denialCookiePath = "/api/auth"

func httpQuery(req *http.Request) (string, error) {
	if req == nil || req.URL == nil || req.URL.ForceQuery || len(req.URL.RawQuery) > 128 {
		return "", ErrStateInvalid
	}
	q, err := url.ParseQuery(req.URL.RawQuery)
	if err != nil {
		return "", err
	}
	if len(q) == 0 {
		return "", nil
	}
	if len(q) != 1 || len(q["cursor"]) != 1 || q.Get("cursor") == "" {
		return "", ErrStateInvalid
	}
	return q.Get("cursor"), nil
}

type DenialRuleLabel struct {
	Name string `json:"name"`
}

type DenialAutomaticReason struct {
	Kind          string            `json:"kind"`
	SchemaVersion int               `json:"schema_version"`
	Params        json.RawMessage   `json:"params"`
	ManualText    string            `json:"manual_text,omitempty"`
	Rules         []DenialRuleLabel `json:"rules,omitempty"`
}

type DenialReason struct {
	Kind        string                 `json:"kind"`
	Reason      string                 `json:"reason"`
	StartedAt   int64                  `json:"started_at"`
	EndsAt      *int64                 `json:"ends_at"`
	Automatic   *AutomaticRestriction  `json:"automatic,omitempty"`
	Metadata    *DenialAutomaticReason `json:"automatic_reason,omitempty"`
	ReasonCodes []string               `json:"reason_codes,omitempty"`
}
type DenialPage struct {
	Restricted bool           `json:"restricted"`
	Items      []DenialReason `json:"items"`
	NextCursor string         `json:"next_cursor,omitempty"`
}

func clearDenialCookie(w http.ResponseWriter) {
	http.SetCookie(w, sessionCookie(DenialCookieName, "", denialCookiePath, true, -1, time.Unix(1, 0)))
}

func (r *Runtime) revokeDenial(req *http.Request) {
	if raw, ok := cookieValue(req, DenialCookieName); ok {
		_ = r.deleteDenial(req.Context(), sha256.Sum256([]byte(raw)))
	}
}

func (r *Runtime) deleteDenial(ctx context.Context, hash [sha256.Size]byte) error {
	_, err := r.db.ExecContext(ctx, `DELETE FROM auth_denial_grants WHERE token_hash=?`, hash[:])
	return err
}

func (r *Runtime) issueDenial(ctx context.Context, discord string) (string, error) {
	if !blacklist.ValidDiscordID(discord) {
		return "", ErrInvalidIdentity
	}
	now := r.now().Unix()
	if now < 0 || now > maxUnixSecond-300 {
		return "", ErrProviderUnavailable
	}
	raw := make([]byte, 32)
	domain := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	defer clear(raw)
	if _, err := rand.Read(domain); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256([]byte(token))
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `DELETE FROM auth_denial_grants WHERE token_hash IN (SELECT token_hash FROM auth_denial_grants WHERE expires_at<=? ORDER BY expires_at LIMIT 100)`, now); err != nil {
		return "", err
	}
	var count int
	if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM auth_denial_grants`).Scan(&count); err != nil {
		return "", err
	}
	if count >= 5000 {
		return "", ErrStateCapacity
	}
	// A fresh verification replaces only the oldest of this identity's four
	// grants, allowing independent tabs without unbounded credential growth.
	if _, err = tx.ExecContext(ctx, `DELETE FROM auth_denial_grants WHERE token_hash IN (SELECT token_hash FROM auth_denial_grants WHERE discord_id=? ORDER BY created_at DESC,token_hash DESC LIMIT -1 OFFSET 3)`, discord); err != nil {
		return "", err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO auth_denial_grants(token_hash,discord_id,cursor_domain,created_at,expires_at) VALUES(?,?,?,?,?)`, hash[:], discord, domain, now, now+300); err != nil {
		return "", err
	}
	return token, tx.Commit()
}

// The cursor authenticates both a position and a grant-specific marker of the
// current decisions. The marker contains no readable identifiers or reasons.
func denialCursor(domain, marker []byte, offset uint64) string {
	data := binary.BigEndian.AppendUint64(nil, offset)
	data = append(data, marker...)
	mac := hmac.New(sha256.New, domain)
	mac.Write(data)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(data))
}

func denialOffset(domain []byte, cursor string) (uint64, []byte, error) {
	if cursor == "" {
		return 0, nil, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	// A still-valid pre-upgrade cursor authenticates only the offset. Ask the
	// client for a fresh page instead of combining unverified prior decisions.
	if err != nil || (len(raw) != 8+sha256.Size && len(raw) != 8+2*sha256.Size) {
		return 0, nil, ErrStateInvalid
	}
	data := raw[:len(raw)-sha256.Size]
	mac := hmac.New(sha256.New, domain)
	mac.Write(data)
	if !hmac.Equal(raw[len(data):], mac.Sum(nil)) {
		return 0, nil, ErrStateInvalid
	}
	offset := binary.BigEndian.Uint64(data)
	if offset > 1000000 {
		return 0, nil, ErrStateInvalid
	}
	return offset, data[8:], nil
}

type denialDecisions struct {
	items   []DenialReason
	firstID sql.NullInt64
	origin  sql.NullString
}

func (d denialDecisions) marker(domain []byte) ([]byte, error) {
	mac := hmac.New(sha256.New, domain)
	// The first immutable event distinguishes two decisions even if the same
	// reason was entered twice in the same second. Appending notes is safe.
	if err := json.NewEncoder(mac).Encode([]any{d.origin.String, d.items}); err != nil {
		return nil, err
	}
	return mac.Sum(nil), nil
}

func readDenialDecisions(ctx context.Context, tx *sql.Tx, discord string, now int64) (denialDecisions, error) {
	var d denialDecisions
	var user int64
	var language string
	var ends sql.NullInt64
	item := DenialReason{Kind: "ban"}
	err := tx.QueryRowContext(ctx, `SELECT id,lang,banned_reason,updated_at,banned_until FROM users
 WHERE discord_id=? AND is_admin=0 AND is_banned=1 AND (banned_until IS NULL OR banned_until>?)`, discord, now).Scan(&user, &language, &item.Reason, &item.StartedAt, &ends)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return d, err
	}
	if err == nil {
		if ends.Valid {
			item.EndsAt = &ends.Int64
		}
		metadata, err := observability.ReadAutomaticReasonTx(ctx, tx, "user_ban", strconv.FormatInt(user, 10))
		if err != nil {
			return d, err
		}
		if metadata != nil {
			item.Metadata = &DenialAutomaticReason{Kind: metadata.Kind, SchemaVersion: metadata.SchemaVersion, Params: metadata.Params, ManualText: metadata.ManualText}
			for _, label := range metadata.Rules {
				item.Metadata.Rules = append(item.Metadata.Rules, DenialRuleLabel{Name: label.Name})
			}
			// Labels are sent once in the typed facts; repeating all of them
			// in this summary could exceed the response byte budget.
			item.Reason = "触发了客户端使用规则。"
			if language == "en" {
				item.Reason = "Client usage rules were matched."
			}
		} else {
			cases, e := readAutomaticRestrictions(ctx, tx, user, now, language)
			if e != nil {
				return d, e
			}
			for _, c := range cases {
				if c.Kind == "ban" {
					item.Automatic = &c
					item.Reason = c.Reason
					break
				}
			}
		}
		d.items = append(d.items, item)
	}

	var codes string
	item = DenialReason{Kind: "blacklist"}
	err = tx.QueryRowContext(ctx, `SELECT b.reason,b.created_at,e.id,e.operation_key,COALESCE(e.reason_codes_json,'[]')
 FROM discord_blacklist b LEFT JOIN discord_blacklist_events e ON e.id=(
 SELECT f.id FROM discord_blacklist_events f WHERE f.discord_id=b.discord_id ORDER BY f.created_at,f.id LIMIT 1)
 WHERE b.discord_id=?`, discord).Scan(&item.Reason, &item.StartedAt, &d.firstID, &d.origin, &codes)
	if errors.Is(err, sql.ErrNoRows) {
		return d, nil
	}
	if err != nil {
		return d, err
	}
	if err := json.Unmarshal([]byte(codes), &item.ReasonCodes); err != nil {
		return d, err
	}
	d.items = append(d.items, item)
	return d, nil
}

func (d denialDecisions) page(ctx context.Context, tx *sql.Tx, discord string, offset uint64) ([]DenialReason, error) {
	// Include one extra row to determine whether more notes are available.
	const size = 21
	start := min(int(offset), len(d.items))
	items := append([]DenialReason{}, d.items[start:]...)
	if !d.firstID.Valid {
		return items, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT safe_note,created_at,reason_codes_json FROM discord_blacklist_events
 WHERE discord_id=? AND safe_note<>'' AND id<>? ORDER BY id LIMIT ? OFFSET ?`, discord, d.firstID.Int64, size-len(items), int(offset)-start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		item := DenialReason{Kind: "blacklist_note"}
		var codes string
		if err := rows.Scan(&item.Reason, &item.StartedAt, &codes); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(codes), &item.ReasonCodes); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (r *Runtime) accessDeniedReasons(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if !requireEmptyBody(w, req) {
		return
	}
	q, err := httpQuery(req)
	if err != nil {
		writeStableError(w, httperr.CodeInvalidRequest, "invalid request")
		return
	}
	if !r.allowOAuthStart(w, req) {
		return
	}
	// Do not mutate cookies on reads. Even an expired grant's response may
	// arrive after a different tab has completed a new verification.
	raw, ok := cookieValue(req, DenialCookieName)
	if !ok || len(raw) != 43 {
		writeStableError(w, httperr.CodeUnauthorized, "verify your identity again")
		return
	}
	hash := sha256.Sum256([]byte(raw))
	ctx, cancel := context.WithTimeout(req.Context(), 2*time.Second)
	defer cancel()
	tx, err := r.readDatabase().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		writeAuthFailure(w, err)
		return
	}
	defer tx.Rollback()
	readFailure := func(err error) {
		_ = tx.Rollback()
		writeAuthFailure(w, err)
	}
	var discord string
	var domain []byte
	err = tx.QueryRowContext(ctx, `SELECT discord_id,cursor_domain FROM auth_denial_grants WHERE token_hash=? AND expires_at>?`, hash[:], r.now().Unix()).Scan(&discord, &domain)
	if errors.Is(err, sql.ErrNoRows) {
		_ = tx.Rollback()
		writeStableError(w, httperr.CodeUnauthorized, "verify your identity again")
		return
	}
	if err != nil {
		readFailure(err)
		return
	}
	offset, previous, err := denialOffset(domain, q)
	if err != nil {
		_ = tx.Rollback()
		writeStableError(w, httperr.CodeInvalidRequest, "invalid cursor")
		return
	}
	// Current authority, the earlier decisions and the requested notes must all
	// agree within the same read snapshot.
	decisions, err := readDenialDecisions(ctx, tx, discord, r.now().Unix())
	if err != nil {
		readFailure(err)
		return
	}
	restricted := len(decisions.items) != 0
	var marker []byte
	if restricted && (q != "" || len(decisions.items) > 1 || decisions.firstID.Valid) {
		marker, err = decisions.marker(domain)
		if err != nil {
			readFailure(err)
			return
		}
		if q != "" && !hmac.Equal(previous, marker) {
			_ = tx.Rollback()
			writeStableError(w, httperr.CodeRefreshRequired, "The current restrictions have changed. Reload the reasons.")
			return
		}
	}
	items, err := decisions.page(ctx, tx, discord, offset)
	if err != nil {
		readFailure(err)
		return
	}
	page := DenialPage{Restricted: restricted, Items: items}
	if len(items) > 20 {
		page.Items = items[:20]
		page.NextCursor = denialCursor(domain, marker, offset+20)
	}
	body, err := textprivacy.MarshalJSON(page)
	for err == nil && len(body)+1 > 128*1024 && len(page.Items) > 1 {
		page.Items = page.Items[:len(page.Items)-1]
		page.NextCursor = denialCursor(domain, marker, offset+uint64(len(page.Items)))
		body, err = textprivacy.MarshalJSON(page)
	}
	if err != nil || len(body)+1 > 128*1024 {
		_ = tx.Rollback()
		writeStableError(w, httperr.CodeInternal, "reasons unavailable")
		return
	}
	if err = tx.Commit(); err != nil {
		writeAuthFailure(w, err)
		return
	}
	if !restricted {
		if err := r.deleteDenial(ctx, hash); err != nil {
			writeAuthFailure(w, err)
			return
		}
	}
	writeJSONBytes(w, http.StatusOK, append(body, '\n'))
}
