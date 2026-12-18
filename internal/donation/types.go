package donation

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/donationstate"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/smartbackoff"
)

var (
	ErrInvalidRequest            = errors.New("donation: invalid request")
	ErrUnauthorized              = errors.New("donation: unauthorized")
	ErrForbidden                 = errors.New("donation: forbidden")
	ErrFeatureDisabled           = errors.New("donation: feature disabled")
	ErrNotFound                  = errors.New("donation: not found")
	ErrConflict                  = errors.New("donation: conflict")
	ErrResourceLocked            = errors.New("donation: resource locked")
	ErrResourceLimit             = errors.New("donation: resource limit exceeded")
	ErrReviewMaterialUnavailable = errors.New("donation: review material unavailable")
	ErrUnavailable               = errors.New("donation: unavailable")
	ErrInvariant                 = errors.New("donation: invariant violation")
)

type OwnerFinalTxAuthorizer interface {
	AuthorizeUserMutation(context.Context, *sql.Tx, int64) error
}

// RoleFinalTxAuthorizer revalidates the exact live role in the final business
// transaction. Admin callers use the environment singleton user ID; steward
// callers use the authenticated user principal supplied by the user registrar.
type RoleFinalTxAuthorizer interface {
	AuthorizeAdminMutation(context.Context, *sql.Tx, int64) error
	AuthorizeStewardMutation(context.Context, *sql.Tx, int64) error
}

type AdminRouteRegistrar interface {
	RegisterAdminRoute(method, pattern string, handler http.Handler) error
}

type UserRouteRegistrar = resources.UserRouteRegistrar
type UserPrincipal = resources.UserPrincipal
type AuthorizedUserHandler = resources.AuthorizedUserHandler

type Page[T any] struct {
	// RefreshAt is the next known change to the counts on this page.
	RefreshAt  int64                `json:"refresh_at,omitempty"`
	Data       []T                  `json:"data"`
	NextCursor *string              `json:"next_cursor"`
	Pagination *pagination.Metadata `json:"pagination,omitempty"`
}

type SafeSource struct {
	Kind          string  `json:"kind"`
	ConnectorType string  `json:"connector_type"`
	BaseURL       string  `json:"base_url"`
	ChannelID     *string `json:"channel_id,omitempty"`
	Name          *string `json:"name,omitempty"`
}

// AdminSafeSource is intentionally independent from SafeSource. Channel
// revision and category are management snapshot facts and must not become
// reachable through the ordinary owner projection.
type AdminSafeSource struct {
	EndpointTags    []string `json:"endpoint_tags,omitempty"`
	Kind            string   `json:"kind"`
	ConnectorType   string   `json:"connector_type"`
	BaseURL         string   `json:"base_url"`
	ChannelID       *string  `json:"channel_id,omitempty"`
	Name            *string  `json:"name,omitempty"`
	ChannelRevision *string  `json:"channel_revision,omitempty"`
	Category        *string  `json:"category,omitempty"`
}

type DonationLimits struct {
	InputTokens  *string `json:"input_tokens"`
	OutputTokens *string `json:"output_tokens"`
	Price        *string `json:"price"`
	Calls        *string `json:"calls"`
	Tokens       *string `json:"tokens"`
}

type DonationUsage struct {
	InputTokensUsed         string `json:"input_tokens_used"`
	OutputTokensUsed        string `json:"output_tokens_used"`
	InputTokensInflight     string `json:"input_tokens_inflight"`
	OutputTokensInflight    string `json:"output_tokens_inflight"`
	UnattributedTotalTokens string `json:"unattributed_total_tokens"`
	PriceUsed               string `json:"price_used"`
	PriceInflight           string `json:"price_inflight"`
	CallsUsed               string `json:"calls_used"`
	CallsInflight           string `json:"calls_inflight"`
	TokensUsed              string `json:"tokens_used"`
	TokensInflight          string `json:"tokens_inflight"`
}

type DonationStreak struct {
	Generation      string `json:"generation"`
	Count           string `json:"count"`
	FailureDisabled bool   `json:"failure_disabled"`
}

type ReviewState struct {
	Required          bool    `json:"required"`
	Revision          *string `json:"revision"`
	MaterialAvailable bool    `json:"material_available"`
}

type DonationKey struct {
	smartbackoff.Projection
	ServiceStatuses []donationstate.ServiceStatus `json:"service_statuses,omitempty"`
	EndpointID      *string                       `json:"endpoint_id"`
	Review          ReviewState                   `json:"review"`
	TokenBreakdown
	FailureDisableThreshold string         `json:"failure_disable_threshold"`
	ID                      string         `json:"id"`
	EndpointKeyID           *string        `json:"endpoint_key_id"`
	DisplayHead             string         `json:"display_head"`
	DisplayTail             string         `json:"display_tail"`
	SafeSource              SafeSource     `json:"safe_source"`
	PhysicalEnabled         bool           `json:"physical_enabled"`
	CharityState            string         `json:"charity_state"`
	RateLimitedUntil        *int64         `json:"rate_limited_until"`
	Limits                  DonationLimits `json:"limits"`
	Usage                   DonationUsage  `json:"usage"`
	TokenReserve            int64          `json:"token_reserve"`
	ExpiresAt               *int64         `json:"expires_at"`
	Streak                  DonationStreak `json:"streak"`
	// SafeNote is retained only as an internal projection field. Owner and
	// export DTOs must never expose the reviewer-only note.
	SafeNote    string  `json:"-"`
	EndedReason *string `json:"ended_reason"`
}

type AdminDonationKey struct {
	smartbackoff.Projection
	ServiceStatuses []donationstate.ServiceStatus `json:"service_statuses,omitempty"`
	OwnerEndpointID *string                       `json:"-"`
	CanManage       bool                          `json:"can_manage"`
	Review          ReviewState                   `json:"review"`
	TokenBreakdown
	FailureDisableThreshold string          `json:"failure_disable_threshold"`
	ID                      string          `json:"id"`
	EndpointKeyID           *string         `json:"endpoint_key_id"`
	DisplayHead             string          `json:"display_head"`
	DisplayTail             string          `json:"display_tail"`
	SafeSource              AdminSafeSource `json:"safe_source"`
	PhysicalEnabled         bool            `json:"physical_enabled"`
	CharityState            string          `json:"charity_state"`
	RateLimitedUntil        *int64          `json:"rate_limited_until"`
	Limits                  DonationLimits  `json:"limits"`
	Usage                   DonationUsage   `json:"usage"`
	TokenReserve            int64           `json:"token_reserve"`
	ExpiresAt               *int64          `json:"expires_at"`
	Streak                  DonationStreak  `json:"streak"`
	EndedReason             *string         `json:"ended_reason"`
	AuthorizedExpiresAt     *int64          `json:"authorized_expires_at"`
	SafeNote                string          `json:"safe_note"`
	MaxConcurrency          *int64          `json:"max_concurrency"`
	MaxRPM                  *int64          `json:"max_rpm"`
	ConcurrencyOverflow     *string         `json:"concurrency_overflow"`
	RPMOverflow             *string         `json:"rpm_overflow"`
	ConcurrencyQueueLimit   *int64          `json:"concurrency_queue_limit"`
	RPMQueueLimit           *int64          `json:"rpm_queue_limit"`
	KeyLimitsRevision       *string         `json:"key_limits_revision"`
	BindingCount            string          `json:"binding_count"`
	Idle                    bool            `json:"idle"`
}

type StewardDonationKey AdminDonationKey

type ReviewResult struct {
	Decision   string `json:"decision"`
	Reason     string `json:"reason"`
	ReviewedAt int64  `json:"reviewed_at"`
}

type Donation struct {
	UseSummary          UseSummary    `json:"use_summary"`
	OwnerHiddenAt       *int64        `json:"owner_hidden_at"`
	DiscordPublicThanks *bool         `json:"discord_public_thanks"`
	ID                  string        `json:"id"`
	Status              string        `json:"status"`
	Revision            string        `json:"revision"`
	Description         string        `json:"description"`
	ReviewResult        *ReviewResult `json:"review_result"`
	Keys                []DonationKey `json:"keys"`
	CreatedAt           int64         `json:"created_at"`
	UpdatedAt           int64         `json:"updated_at"`
}

type DonationOwner struct {
	UserID      string  `json:"user_id"`
	DiscordID   *string `json:"discord_id"`
	DisplayName string  `json:"display_name"`
}

type StewardDonationOwner DonationOwner

type DonationReviewer struct {
	UserID *string `json:"user_id"`
	Role   string  `json:"role"`
}

// DonationHandling is shared management state; it deliberately omits actor IDs.
type DonationHandling struct {
	State           string  `json:"state"`
	Revision        string  `json:"revision"`
	ProcessedAt     *int64  `json:"processed_at"`
	ProcessedByRole *string `json:"processed_by_role"`
	ClosedAt        *int64  `json:"closed_at"`
	ClosedReason    *string `json:"closed_reason"`
}

type HandlingReceipt struct {
	DonationID string           `json:"donation_id"`
	Handling   DonationHandling `json:"handling"`
}

type DonationBadge struct {
	PendingCount string `json:"pending_count"`
	ServerNow    int64  `json:"server_now"`
}

// Management roles expose identical donation facts after role authorization.
// The ordinary owner's projection remains separate.
type AdminDonation struct {
	UseSummary                   UseSummary         `json:"use_summary"`
	FirstApprovalOrigin          string             `json:"first_approval_origin"`
	CanForceReject               bool               `json:"can_force_reject"`
	ForceRejectUnavailableReason *string            `json:"force_reject_unavailable_reason"`
	DiscordPublicThanks          *bool              `json:"discord_public_thanks"`
	ID                           string             `json:"id"`
	Status                       string             `json:"status"`
	Revision                     string             `json:"revision"`
	Description                  string             `json:"description"`
	ReviewResult                 *ReviewResult      `json:"review_result"`
	Keys                         []AdminDonationKey `json:"keys"`
	Owner                        *DonationOwner     `json:"owner"`
	Reviewer                     *DonationReviewer  `json:"reviewer"`
	Handling                     DonationHandling   `json:"handling"`
	CreatedAt                    int64              `json:"created_at"`
	UpdatedAt                    int64              `json:"updated_at"`
}

type StewardDonation struct {
	UseSummary                   UseSummary            `json:"use_summary"`
	FirstApprovalOrigin          string                `json:"first_approval_origin"`
	CanForceReject               bool                  `json:"can_force_reject"`
	ForceRejectUnavailableReason *string               `json:"force_reject_unavailable_reason"`
	DiscordPublicThanks          *bool                 `json:"discord_public_thanks"`
	ID                           string                `json:"id"`
	Status                       string                `json:"status"`
	Revision                     string                `json:"revision"`
	Description                  string                `json:"description"`
	ReviewResult                 *ReviewResult         `json:"review_result"`
	Keys                         []StewardDonationKey  `json:"keys"`
	Owner                        *StewardDonationOwner `json:"owner"`
	Reviewer                     *DonationReviewer     `json:"reviewer"`
	Handling                     DonationHandling      `json:"handling"`
	CreatedAt                    int64                 `json:"created_at"`
	UpdatedAt                    int64                 `json:"updated_at"`
}

type CreateKeyInput struct {
	NativeServices                                 []contract.NativeService
	CredentialID, CredentialVersion, GrantRevision int64
	DiscoverySourceID, DiscoverySourceRevision     *int64
	FailureDisableThreshold                        *string
	EndpointKeyID                                  int64
	ExpiresAt                                      *int64
}

type CreateInput struct {
	DiscordPublicThanks bool
	Description         string
	Keys                []CreateKeyInput
	OwnershipAuthorized bool
}

type EditInput struct {
	DiscordPublicThanks *bool
	Description         string
	ExpectedRevision    int64
}

type RevisionInput struct {
	ExpectedRevision int64
}

type TerminateInput struct {
	ExpectedRevision int64
	Confirmation     string
}

type KeySetting struct {
	ExpectedReviewRevision *int64
	SplitTokens            KeyManagementInput
	DonationKeyID          int64
	PriceLimit             *string
	CallsLimit             *string
	TokensLimit            *string
	TokenReserve           int64
	Enabled                bool
	SafeNote               string
	ExpiresAt              *int64
}

type ReviewInput struct {
	Decision         string
	ExpectedRevision int64
	Reason           string
	KeySettings      []KeySetting
}

type KeyManagementInput struct {
	InputTokensLimit          **string
	OutputTokensLimit         **string
	InputTokenReserve         **string
	OutputTokenReserve        **string
	ExpectedRevision          int64
	ExpectedKeyLimitsRevision int64
	MaxConcurrency            *int64
	MaxRPM                    *int64
	ConcurrencyOverflow       *string
	RPMOverflow               *string
	ConcurrencyQueueLimit     *int64
	RPMQueueLimit             *int64
	Enabled                   *bool
	PriceLimit                **string
	CallsLimit                **string
	TokensLimit               **string
	TokenReserve              *int64
	SafeNote                  *string
	ExpiresAt                 **int64
	ResetFailureStreak        bool
}

type ExportDonation struct {
	OwnerHiddenAt       *int64              `json:"owner_hidden_at"`
	DiscordPublicThanks *bool               `json:"discord_public_thanks"`
	ID                  string              `json:"id"`
	Status              string              `json:"status"`
	Description         string              `json:"description"`
	ReviewResult        *ReviewResult       `json:"review_result"`
	Keys                []ExportDonationKey `json:"keys"`
	CreatedAt           int64               `json:"created_at"`
	UpdatedAt           int64               `json:"updated_at"`
}

// ExportDonationKey is deliberately independent from owner and administrator
// projections so future role-only fields cannot widen the personal export.
type ManualModelExport struct {
	UpstreamModelID string `json:"upstream_model_id"`
	DisplayName     string `json:"display_name"`
}

type ExportDonationKey struct {
	smartbackoff.Projection
	Review       ReviewState         `json:"review"`
	ManualModels []ManualModelExport `json:"manual_models"`
	TokenBreakdown
	FailureDisableThreshold string                      `json:"failure_disable_threshold"`
	RecurringLimits         []donationquota.RuleView    `json:"recurring_limits"`
	ModelLimits             []donationquota.ModelExport `json:"model_limits"`
	ID                      string                      `json:"id"`
	EndpointKeyID           *string                     `json:"endpoint_key_id"`
	DisplayHead             string                      `json:"display_head"`
	DisplayTail             string                      `json:"display_tail"`
	SafeSource              SafeSource                  `json:"safe_source"`
	PhysicalEnabled         bool                        `json:"physical_enabled"`
	CharityState            string                      `json:"charity_state"`
	RateLimitedUntil        *int64                      `json:"rate_limited_until"`
	Limits                  DonationLimits              `json:"limits"`
	Usage                   DonationUsage               `json:"usage"`
	TokenReserve            int64                       `json:"token_reserve"`
	AuthorizedExpiresAt     *int64                      `json:"authorized_expires_at"`
	ExpiresAt               *int64                      `json:"expires_at"`
	Streak                  DonationStreak              `json:"streak"`
	EndedReason             *string                     `json:"ended_reason"`
}
