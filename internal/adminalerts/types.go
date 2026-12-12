package adminalerts

import "github.com/waiting-here/NonbiriAPI/internal/pagination"

type Kind string

const (
	KindAccountDeleted            Kind = "account_deleted"
	KindFetchFailed               Kind = "fetch_failed"
	KindForwardError              Kind = "forward_error"
	KindRegistrationRejected      Kind = "registration_rejected"
	KindMaintenanceEnabled        Kind = "maintenance_enabled"
	KindDonationFailureDisabled   Kind = "donation_failure_disabled"
	KindIssueProjectionIncomplete Kind = "issue_projection_incomplete"
	KindReportRetryExhausted      Kind = "report_retry_exhausted"
	KindFishingRetryExhausted     Kind = "fishing_retry_exhausted"
	KindRPSTerminalRetrying       Kind = "rps_terminal_retrying"
	KindWorkerCheckpointFailed    Kind = "worker_checkpoint_failed"
	KindRiskMinuteCapacity        Kind = "risk_minute_capacity"
	KindInvariantViolation        Kind = "invariant_violation"
)

func validKind(value string) bool {
	switch Kind(value) {
	case KindAccountDeleted, KindFetchFailed, KindForwardError, KindRegistrationRejected,
		KindMaintenanceEnabled, KindDonationFailureDisabled,
		KindIssueProjectionIncomplete, KindReportRetryExhausted,
		KindFishingRetryExhausted, KindRPSTerminalRetrying,
		KindWorkerCheckpointFailed, KindRiskMinuteCapacity, KindInvariantViolation:
		return true
	default:
		return false
	}
}

type AdminAlert struct {
	AccountDeletion *AccountDeletion `json:"account_deletion,omitempty"`
	ID              string           `json:"id"`
	Kind            Kind             `json:"kind"`
	Subtype         string           `json:"subtype,omitempty"`
	Message         string           `json:"message"`
	Ref             *string          `json:"ref"`
	SubjectUserID   *string          `json:"subject_user_id"`
	CreatedAt       int64            `json:"created_at"`
	Resolved        bool             `json:"resolved"`
	ResolvedAt      *int64           `json:"resolved_at"`
}

type Page[T any] struct {
	Maintenance *MaintenanceStatus   `json:"maintenance,omitempty"`
	Data        []T                  `json:"data"`
	NextCursor  *string              `json:"next_cursor"`
	Pagination  *pagination.Metadata `json:"pagination,omitempty"`
}

type ListQuery struct {
	Kind     Kind
	Resolved *bool
	Cursor   string
	Limit    int
	Numbered *pagination.Request
}
