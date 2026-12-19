package activities

import (
	"fmt"
	"time"
)

var beijingLocation = time.FixedZone("Asia/Shanghai", 8*60*60)

func validateThursdayWindow(periodKey string, opensAt, decisionNow int64) error {
	if opensAt < 0 || opensAt > maxUnixSecond-86400 || decisionNow < 0 || decisionNow > maxUnixSecond {
		return ErrInvalidRequest
	}
	parsed, err := time.ParseInLocation("2006-01-02", periodKey, beijingLocation)
	if err != nil || parsed.Format("2006-01-02") != periodKey || parsed.Weekday() != time.Thursday || parsed.Unix() != opensAt {
		return ErrInvalidRequest
	}
	if decisionNow >= opensAt {
		return ErrConflict
	}
	return nil
}

func naturalThursdayOpen(now, opensAt, closesAt int64) bool {
	return opensAt >= 0 && closesAt == opensAt+86400 && now >= opensAt && now < closesAt
}

const thursdayResultWindow = 7 * 86400 // measured from opening

func resultVisible(now, opensAt int64) bool {
	if opensAt < 0 || opensAt > maxUnixSecond-thursdayResultWindow {
		return false
	}
	return now >= opensAt+86400 && now < opensAt+thursdayResultWindow
}

func nextSiteMidnight(now int64, offsetMinutes int) int64 {
	offset := int64(offsetMinutes) * 60
	// Site time uses a fixed offset. Truncate on the local calendar, even
	// for a negative local Unix timestamp on the first supported day.
	return time.Unix(now+offset, 0).UTC().Truncate(24*time.Hour).Unix() + 86400 - offset
}

// These changes do not require a write, so an active stream may be silent.
func (s *ActivitiesSnapshot) refreshBy(at int64) {
	if at > s.Thursday.ServerNow && at <= maxUnixSecond && (s.RefreshAt == 0 || at < s.RefreshAt) {
		s.RefreshAt = at
	}
}

func poolCursorScope(poolType, state string) string {
	return fmt.Sprintf("admin-pools/v1/%s/%s", poolType, state)
}
