package riskaudit

import (
	"context"
	"database/sql"
	"encoding/hex"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

type BrowserAssociation struct {
	UserID    int64  `json:"user_id,string"`
	FirstSeen int64  `json:"first_seen"`
	LastSeen  int64  `json:"last_seen"`
	Username  string `json:"username,omitempty"`
	DiscordID string `json:"discord_id,omitempty"`
}

type SharedBrowser struct {
	BrowserID      string               `json:"browser_id"`
	Users          int                  `json:"users"`
	FirstSeen      int64                `json:"first_seen"`
	LastAdded      int64                `json:"last_added"`
	LastSeen       int64                `json:"last_seen"`
	Preview        []BrowserAssociation `json:"preview"`
	MemberPosition int                  `json:"member_position,omitempty"`
}

type browserPage = Page[SharedBrowser]

type SharedBrowserPage struct {
	browserPage
	CanReadUsers bool `json:"can_read_users"`
}

type SharedBrowserDetail struct {
	BrowserID    string               `json:"browser_id"`
	Users        int                  `json:"users"`
	FirstSeen    int64                `json:"first_seen"`
	LastAdded    int64                `json:"last_added"`
	LastSeen     int64                `json:"last_seen"`
	CanReadUsers bool                 `json:"can_read_users"`
	Associations []BrowserAssociation `json:"associations"`
	Page         string               `json:"page"`
	PageSize     int                  `json:"page_size"`
	TotalItems   string               `json:"total_items"`
	TotalPages   string               `json:"total_pages"`
}

const browserPreviewSize = 3
const currentBrowserMembers = ` FROM browser_associations b JOIN users u ON u.id=b.user_id WHERE b.expires_at>? AND b.last_seen<=? AND u.is_admin=0`
const browserMembersSQL = currentBrowserMembers + ` AND b.browser_digest=?`

type BrowserGroupFilter struct {
	UserID        int64
	Search        string
	Sort          string
	LookbackHours int64
	MinUsers      int64
}

func validBrowserPage(number int64, size int) bool {
	return number >= 1 && number <= 2147483647 && (size == 10 || size == 20 || size == 50 || size == 100)
}

func (f BrowserGroupFilter) order() string {
	switch f.Sort {
	case "", "added":
		return "MAX(b.first_seen) DESC,b.browser_digest"
	case "active":
		return "MAX(b.last_seen) DESC,b.browser_digest"
	case "users":
		return "COUNT(*) DESC,b.browser_digest"
	}
	return ""
}

func (f BrowserGroupFilter) groups(now int64, profiles bool) (string, []any) {
	query := currentBrowserMembers
	args := []any{now, now}
	if f.UserID != 0 {
		// Follow an account by its exact site ID. Restrict the digest set first
		// so every eligible peer remains available to counts, search and preview.
		query += ` AND b.browser_digest IN (SELECT b.browser_digest` + currentBrowserMembers + ` AND b.user_id=?)`
		args = append(args, now, now, f.UserID)
	}
	query += ` GROUP BY b.browser_digest HAVING COUNT(*)>=?`
	args = append(args, max(int64(2), f.MinUsers))
	if f.LookbackHours != 0 {
		query += ` AND MAX(b.first_seen)>=?`
		args = append(args, now-f.LookbackHours*3600)
	}
	if f.Search != "" {
		// Match the group after aggregation, keeping every eligible peer in the counts and preview.
		match := `CAST(b.user_id AS TEXT)=?`
		args = append(args, f.Search)
		if profiles {
			match += ` OR instr(lower(u.username),lower(?))>0 OR u.discord_id=?`
			args = append(args, f.Search, f.Search)
		}
		query += ` AND MAX(CASE WHEN ` + match + ` THEN 1 ELSE 0 END)=1`
	}
	return query, args
}

func browserAccountQuery(profiles bool) string {
	identity := `,'',''`
	if profiles {
		identity = `,u.username,COALESCE(u.discord_id,'')`
	}
	return `SELECT b.user_id,b.first_seen,b.last_seen` + identity + browserMembersSQL
}

func (item *BrowserAssociation) fields() []any {
	return []any{&item.UserID, &item.FirstSeen, &item.LastSeen, &item.Username, &item.DiscordID}
}

func readBrowserAccounts(rows *sql.Rows) ([]BrowserAssociation, error) {
	defer rows.Close()
	items := []BrowserAssociation{}
	for rows.Next() {
		var item BrowserAssociation
		if err := rows.Scan(item.fields()...); err != nil {
			return nil, ErrUnavailable
		}
		items = append(items, item)
	}
	if rows.Err() != nil {
		return nil, ErrUnavailable
	}
	return items, nil
}

// SharedBrowsers counts and projects current accounts in one authorized read snapshot.
func (r *Repository) SharedBrowsers(ctx context.Context, actor Actor, number int64, size int, filter BrowserGroupFilter) (SharedBrowserPage, error) {
	page := SharedBrowserPage{browserPage: browserPage{Items: []SharedBrowser{}, Coverage: "authenticated_browser_sessions"}}
	order := filter.order()
	if !validBrowserPage(number, size) || order == "" || filter.UserID < 0 || filter.MinUsers < 0 ||
		(filter.LookbackHours != 0 && filter.LookbackHours != 24 && filter.LookbackHours != 168) {
		return page, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(authz.WithStewardPermission(ctx, "risk.read"), 5*time.Second)
	defer cancel()
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if page.CanReadUsers, err = profileAccess(ctx, tx, actor); err != nil {
		return page, err
	}
	now := r.now().Unix()
	page.From, page.To = max(int64(0), now-int64(Retention/time.Second)), now
	if filter.LookbackHours > 0 {
		page.From = max(int64(0), now-filter.LookbackHours*3600)
	}
	groups, args := filter.groups(now, page.CanReadUsers)
	var total int64
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM (SELECT b.browser_digest`+groups+`)`, args...).Scan(&total); err != nil {
		return page, ErrUnavailable
	}
	pages := max(int64(1), (total+int64(size)-1)/int64(size))
	number = min(number, pages)
	page.Page, page.PageSize = strconv.FormatInt(number, 10), size
	page.TotalItems, page.TotalPages = strconv.FormatInt(total, 10), strconv.FormatInt(pages, 10)
	page.HasMore = number < pages
	if total == 0 {
		return page, nil
	}
	// Members are paged in ascending site ID order. The exact filter below
	// guarantees membership. Count through the selected ID with the other
	// aggregates, without ranking or loading the rest of a large group.
	position := "0"
	if filter.UserID != 0 {
		position = "COUNT(*) FILTER (WHERE b.user_id<=?)"
		args = append([]any{filter.UserID}, args...)
	}
	rows, err := tx.QueryContext(ctx, `SELECT b.browser_digest,COUNT(*),MIN(b.first_seen),MAX(b.first_seen),MAX(b.last_seen),`+position+groups+` ORDER BY `+order+` LIMIT ? OFFSET ?`, append(args, size, (number-1)*int64(size))...)
	if err != nil {
		return page, ErrUnavailable
	}
	for rows.Next() {
		var item SharedBrowser
		if err = rows.Scan(&item.BrowserID, &item.Users, &item.FirstSeen, &item.LastAdded, &item.LastSeen, &item.MemberPosition); err != nil {
			rows.Close()
			return page, ErrUnavailable
		}
		page.Items = append(page.Items, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return page, ErrUnavailable
	}
	if err := fillBrowserPreviews(ctx, tx, page.Items, page.CanReadUsers, now); err != nil {
		return page, err
	}
	return page, nil
}

// Each branch seeks one page digest via its covering index and retains three rows.
// One statement fetches the whole page without ranking unrelated groups or expanding their members.
func browserPreviewQuery(groups []SharedBrowser, profiles bool, now int64) (string, []any) {
	branch := `SELECT ? AS page_index,members.* FROM (` + browserAccountQuery(profiles) + ` ORDER BY b.first_seen DESC,b.user_id LIMIT ` + strconv.Itoa(browserPreviewSize) + `) members`
	branches := make([]string, len(groups))
	args := make([]any, 0, len(groups)*4)
	for i, group := range groups {
		branches[i] = branch
		args = append(args, i, now, now, group.BrowserID)
	}
	// Each component preserves its top three, and the outer order is independent of the union plan.
	return `SELECT * FROM (` + strings.Join(branches, ` UNION ALL `) + `) ORDER BY page_index,first_seen DESC,user_id`, args
}

func fillBrowserPreviews(ctx context.Context, tx *sql.Tx, groups []SharedBrowser, profiles bool, now int64) error {
	query, args := browserPreviewQuery(groups, profiles, now)
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return ErrUnavailable
	}
	defer rows.Close()
	for rows.Next() {
		var groupIndex int
		var member BrowserAssociation
		if err := rows.Scan(append([]any{&groupIndex}, member.fields()...)...); err != nil {
			return ErrUnavailable
		}
		groups[groupIndex].Preview = append(groups[groupIndex].Preview, member)
	}
	if rows.Err() != nil {
		return ErrUnavailable
	}
	return nil
}

func (r *Repository) SharedBrowserMembers(ctx context.Context, actor Actor, digest string, number int64, size int) (SharedBrowserDetail, error) {
	page := SharedBrowserDetail{BrowserID: digest, Associations: []BrowserAssociation{}}
	if !validBrowserPage(number, size) || len(digest) != 64 || digest != strings.ToLower(digest) {
		return page, ErrInvalid
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return page, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(authz.WithStewardPermission(ctx, "risk.read"), 5*time.Second)
	defer cancel()
	tx, err := r.begin(ctx, actor, false)
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if page.CanReadUsers, err = profileAccess(ctx, tx, actor); err != nil {
		return page, err
	}
	now := r.now().Unix()
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(MIN(b.first_seen),0),COALESCE(MAX(b.first_seen),0),COALESCE(MAX(b.last_seen),0)`+browserMembersSQL, now, now, digest).Scan(&page.Users, &page.FirstSeen, &page.LastAdded, &page.LastSeen); err != nil {
		return page, ErrUnavailable
	}
	if page.Users < 2 {
		return page, ErrNotFound
	}
	pages := max(int64(1), (int64(page.Users)+int64(size)-1)/int64(size))
	number = min(number, pages)
	page.Page, page.PageSize = strconv.FormatInt(number, 10), size
	page.TotalItems, page.TotalPages = strconv.Itoa(page.Users), strconv.FormatInt(pages, 10)
	rows, err := tx.QueryContext(ctx, browserAccountQuery(page.CanReadUsers)+` ORDER BY b.user_id LIMIT ? OFFSET ?`, now, now, digest, size, (number-1)*int64(size))
	if err != nil {
		return page, ErrUnavailable
	}
	page.Associations, err = readBrowserAccounts(rows)
	return page, err
}

func serveSharedBrowsers(repository *Repository, actor Actor, w http.ResponseWriter, r *http.Request) {
	serveBrowserPage(repository, actor, w, r, false)
}

func serveSharedBrowser(repository *Repository, actor Actor, w http.ResponseWriter, r *http.Request) {
	serveBrowserPage(repository, actor, w, r, true)
}

func serveBrowserPage(repository *Repository, actor Actor, w http.ResponseWriter, r *http.Request, detail bool) {
	w.Header().Set("Cache-Control", "no-store")
	if len(r.URL.RawQuery) > 4096 || r.ContentLength != 0 {
		auditError(w, ErrInvalid)
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		auditError(w, ErrInvalid)
		return
	}
	for key, values := range q {
		listFilter := !detail && (key == "user_id" || key == "q" || key == "sort" || key == "lookback_hours" || key == "min_users")
		if (key != "page" && key != "page_size" && !listFilter) || len(values) != 1 {
			auditError(w, ErrInvalid)
			return
		}
	}
	number, err := intQuery(q, "page", 1)
	if err != nil {
		auditError(w, err)
		return
	}
	size, err := intQuery(q, "page_size", 20)
	if err != nil || size > 100 {
		auditError(w, ErrInvalid)
		return
	}
	var result any
	if detail {
		result, err = repository.SharedBrowserMembers(r.Context(), actor, r.PathValue("id"), number, int(size))
	} else {
		minUsers, minErr := intQuery(q, "min_users", 2)
		hours, hoursErr := intQuery(q, "lookback_hours", 0)
		userID, userErr := intQuery(q, "user_id", 0)
		if minErr != nil || hoursErr != nil || userErr != nil || (q.Has("user_id") && userID == 0) {
			auditError(w, ErrInvalid)
			return
		}
		result, err = repository.SharedBrowsers(r.Context(), actor, number, int(size), BrowserGroupFilter{
			UserID: userID, MinUsers: minUsers, LookbackHours: hours, Search: strings.TrimSpace(q.Get("q")), Sort: q.Get("sort"),
		})
	}
	if err != nil {
		auditError(w, err)
		return
	}
	auditJSON(w, http.StatusOK, result)
}
