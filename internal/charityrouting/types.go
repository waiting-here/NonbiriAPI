// Package charityrouting owns logical charity models, their ordered bindings,
// and the safe immutable candidate projection consumed by the claim rail.
package charityrouting

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/waiting-here/NonbiriAPI/internal/charitydiscount"
	"github.com/waiting-here/NonbiriAPI/internal/charityscope"
	"log/slog"
	"net/http"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/donation"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/rolepolicy"
	"github.com/waiting-here/NonbiriAPI/internal/routing"
	"github.com/waiting-here/NonbiriAPI/internal/sessionheader"
	"github.com/waiting-here/NonbiriAPI/internal/transportpolicy"
)

var (
	ErrInvalidRequest      = errors.New("charity routing: invalid request")
	ErrUnauthorized        = errors.New("charity routing: unauthorized")
	ErrForbidden           = errors.New("charity routing: forbidden")
	ErrNotFound            = errors.New("charity routing: not found")
	ErrConflict            = errors.New("charity routing: conflict")
	ErrResourceLimit       = errors.New("charity routing: resource limit exceeded")
	ErrUnavailable         = errors.New("charity routing: unavailable")
	ErrEntropyUnavailable  = errors.New("charity routing: candidate ordering entropy unavailable")
	ErrInvariant           = errors.New("charity routing: invariant violation")
	ErrFeatureDisabled     = errors.New("charity routing: feature disabled")
	ErrCharitySuspended    = errors.New("charity routing: caller suspended")
	ErrInsufficientCredits = errors.New("charity routing: insufficient credits")
	ErrContentTooShort     = errors.New("charity routing: content too short")
)

type ContentTooShortError struct {
	Actual    int
	Minimum   int
	RequestID string
}

func (e *ContentTooShortError) Error() string {
	if e == nil {
		return ErrContentTooShort.Error()
	}
	return fmt.Sprintf("charity routing: content has %d runes; minimum is %d", e.Actual, e.Minimum)
}

func (*ContentTooShortError) Unwrap() error { return ErrContentTooShort }

type RoleFinalTxAuthorizer = donation.RoleFinalTxAuthorizer
type AdminRouteRegistrar = donation.AdminRouteRegistrar
type UserRouteRegistrar = resources.UserRouteRegistrar
type UserPrincipal = resources.UserPrincipal
type AuthorizedUserHandler = resources.AuthorizedUserHandler

type DonationStateOwner interface {
	MaterializeExpiryTx(context.Context, *sql.Tx, int64, int64) (bool, error)
	MaterializeDueExpiriesTx(context.Context, *sql.Tx, int64, int) error
}

type Page[T any] struct {
	Data       []T                  `json:"data"`
	NextCursor *string              `json:"next_cursor"`
	Pagination *pagination.Metadata `json:"pagination,omitempty"`
}

type CapabilityTokenPrices struct {
	UncachedInput   string `json:"uncached_input"`
	CacheWriteInput string `json:"cache_write_input"`
	CacheReadInput  string `json:"cache_read_input"`
	Output          string `json:"output"`
}

type CapabilityPricing struct {
	UserModalitiesMilli           *CapabilityModalityPricing `json:"user_modalities_milli,omitempty"`
	DiscountedUserModalitiesMilli *CapabilityModalityPricing `json:"discounted_user_modalities_milli,omitempty"`
	CurrentUserModalitiesMilli    *CapabilityModalityPricing `json:"current_user_modalities_milli,omitempty"`
	CurrentUserPriceMilli         *string                    `json:"current_user_price_milli"`
	CurrentUserPricesMilli        *CapabilityTokenPrices     `json:"current_user_prices_milli"`
	LongContext                   *CapabilityLongContext     `json:"long_context,omitempty"`
	ContextPenalty                *CapabilityContextPenalty  `json:"context_penalty,omitempty"`
	Mode                          string                     `json:"mode"`
	UserPriceMilli                *string                    `json:"user_price_milli"`
	DiscountedUserPriceMilli      *string                    `json:"discounted_user_price_milli"`
	UserPricesMilli               *CapabilityTokenPrices     `json:"user_prices_milli"`
	DiscountedUserPricesMilli     *CapabilityTokenPrices     `json:"discounted_user_prices_milli"`
}

type CapabilityDiscount struct {
	Enabled bool   `json:"enabled"`
	Percent int    `json:"percent"`
	StartAt *int64 `json:"start_at"`
	EndAt   *int64 `json:"end_at"`
}

type CapabilityModel struct {
	AutoIgnoreUnsupportedParameters bool                      `json:"auto_ignore_unsupported_parameters"`
	RecurringDiscount               charitydiscount.Config    `json:"recurring_discount"`
	EffectiveDiscount               charitydiscount.Effective `json:"effective_discount"`
	ModelTypes                      modeltype.Set             `json:"model_types"`
	RecentSuccess                   observability.SuccessRate `json:"recent_success"`
	ID                              string                    `json:"id"`
	Provider                        string                    `json:"provider"`
	Model                           string                    `json:"model"`
	FullName                        string                    `json:"full_name"`
	Pricing                         CapabilityPricing         `json:"pricing"`
	Discount                        CapabilityDiscount        `json:"discount"`
}

type Capability struct {
	State          string            `json:"state"`
	Models         []CapabilityModel `json:"models"`
	DonationIntake string            `json:"donation_intake"`
	ServerNow      int64             `json:"server_now"`
}

type AdminTokenPrices struct {
	UncachedInput   string `json:"uncached_input"`
	CacheWriteInput string `json:"cache_write_input"`
	CacheReadInput  string `json:"cache_read_input"`
	Output          string `json:"output"`
}

type AdminPricing struct {
	UserModalities  *AdminModalityPricing `json:"user_modalities,omitempty"`
	DonorModalities *AdminModalityPricing `json:"donor_modalities,omitempty"`
	LongContext     *AdminLongContext     `json:"long_context,omitempty"`
	ContextPenalty  *AdminContextPenalty  `json:"context_penalty,omitempty"`
	Mode            string                `json:"mode"`
	UserPrice       *string               `json:"user_price,omitempty"`
	DonorReward     *string               `json:"donor_reward,omitempty"`
	UserPrices      *AdminTokenPrices     `json:"user_prices,omitempty"`
	DonorRewards    *AdminTokenPrices     `json:"donor_rewards,omitempty"`
}

type AdminDiscount struct {
	Enabled bool   `json:"enabled"`
	Percent int    `json:"percent"`
	StartAt *int64 `json:"start_at"`
	EndAt   *int64 `json:"end_at"`
}

type AdminRollingSuccess struct {
	SampleCount  string  `json:"sample_count"`
	SuccessCount string  `json:"success_count"`
	Percent      *string `json:"percent"`
}

type AdminCharityModel struct {
	AutoIgnoreUnsupportedParameters bool                      `json:"auto_ignore_unsupported_parameters"`
	CloudflareProxyEnabled          bool                      `json:"cloudflare_proxy_enabled"`
	CloudflareProxyMode             string                    `json:"cloudflare_proxy_mode"`
	RecurringDiscount               charitydiscount.Config    `json:"recurring_discount"`
	EffectiveDiscount               charitydiscount.Effective `json:"effective_discount"`
	ServerNow                       int64                     `json:"server_now"`
	SessionHeaders                  []sessionheader.Config    `json:"session_headers"`
	ModelTypes                      modeltype.Set             `json:"model_types"`
	TransportRule                   transportpolicy.Rule      `json:"transport_rule"`
	RolePolicy                      rolepolicy.Policy         `json:"role_policy"`
	IsMainstream                    bool                      `json:"is_mainstream"`
	ExcludedRequestFields           []string                  `json:"excluded_request_fields"`
	TokenReserveCredits             *string                   `json:"token_reserve_credits"`
	AllowedLevels                   []int                     `json:"allowed_levels"`
	PublicDescription               string                    `json:"public_description"`
	RouteStrategy                   string                    `json:"route_strategy"`
	AffinityTTLSeconds              int                       `json:"affinity_ttl_seconds"`
	ID                              string                    `json:"id"`
	Provider                        string                    `json:"provider"`
	Model                           string                    `json:"model"`
	FullName                        string                    `json:"full_name"`
	Enabled                         bool                      `json:"enabled"`
	Pricing                         AdminPricing              `json:"pricing"`
	Discount                        AdminDiscount             `json:"discount"`
	FlattenToolCalls                bool                      `json:"flatten_tool_calls"`
	Revision                        string                    `json:"revision"`
	BindingRevision                 string                    `json:"binding_revision"`
	BindingCount                    string                    `json:"binding_count"`
	RollingSuccess                  AdminRollingSuccess       `json:"rolling_success"`
	CreatedAt                       int64                     `json:"created_at"`
	UpdatedAt                       int64                     `json:"updated_at"`
}

// Steward DTOs are deliberately independently compiled, including nested
// role projections.
type StewardTokenPrices struct {
	UncachedInput   string `json:"uncached_input"`
	CacheWriteInput string `json:"cache_write_input"`
	CacheReadInput  string `json:"cache_read_input"`
	Output          string `json:"output"`
}

type StewardPricing struct {
	UserModalities  *StewardModalityPricing `json:"user_modalities,omitempty"`
	DonorModalities *StewardModalityPricing `json:"donor_modalities,omitempty"`
	LongContext     *StewardLongContext     `json:"long_context,omitempty"`
	ContextPenalty  *StewardContextPenalty  `json:"context_penalty,omitempty"`
	Mode            string                  `json:"mode"`
	UserPrice       *string                 `json:"user_price,omitempty"`
	DonorReward     *string                 `json:"donor_reward,omitempty"`
	UserPrices      *StewardTokenPrices     `json:"user_prices,omitempty"`
	DonorRewards    *StewardTokenPrices     `json:"donor_rewards,omitempty"`
}

type StewardDiscount struct {
	Enabled bool   `json:"enabled"`
	Percent int    `json:"percent"`
	StartAt *int64 `json:"start_at"`
	EndAt   *int64 `json:"end_at"`
}

type StewardRollingSuccess struct {
	SampleCount  string  `json:"sample_count"`
	SuccessCount string  `json:"success_count"`
	Percent      *string `json:"percent"`
}

type StewardCharityModel struct {
	AutoIgnoreUnsupportedParameters bool                      `json:"auto_ignore_unsupported_parameters"`
	CloudflareProxyEnabled          bool                      `json:"cloudflare_proxy_enabled"`
	CloudflareProxyMode             string                    `json:"cloudflare_proxy_mode"`
	RecurringDiscount               charitydiscount.Config    `json:"recurring_discount"`
	EffectiveDiscount               charitydiscount.Effective `json:"effective_discount"`
	ServerNow                       int64                     `json:"server_now"`
	SessionHeaders                  []sessionheader.Config    `json:"session_headers"`
	ModelTypes                      modeltype.Set             `json:"model_types"`
	TransportRule                   transportpolicy.Rule      `json:"transport_rule"`
	RolePolicy                      rolepolicy.Policy         `json:"role_policy"`
	IsMainstream                    bool                      `json:"is_mainstream"`
	ExcludedRequestFields           []string                  `json:"excluded_request_fields"`
	TokenReserveCredits             *string                   `json:"token_reserve_credits"`
	AllowedLevels                   []int                     `json:"allowed_levels"`
	PublicDescription               string                    `json:"public_description"`
	RouteStrategy                   string                    `json:"route_strategy"`
	AffinityTTLSeconds              int                       `json:"affinity_ttl_seconds"`
	ID                              string                    `json:"id"`
	Provider                        string                    `json:"provider"`
	Model                           string                    `json:"model"`
	FullName                        string                    `json:"full_name"`
	Enabled                         bool                      `json:"enabled"`
	Pricing                         StewardPricing            `json:"pricing"`
	Discount                        StewardDiscount           `json:"discount"`
	FlattenToolCalls                bool                      `json:"flatten_tool_calls"`
	Revision                        string                    `json:"revision"`
	BindingRevision                 string                    `json:"binding_revision"`
	BindingCount                    string                    `json:"binding_count"`
	RollingSuccess                  StewardRollingSuccess     `json:"rolling_success"`
	CreatedAt                       int64                     `json:"created_at"`
	UpdatedAt                       int64                     `json:"updated_at"`
}

type CandidateSource struct {
	ConnectorType         string `json:"connector_type"`
	CanonicalBaseURL      string `json:"canonical_base_url"`
	DisplayHead           string `json:"display_head"`
	DisplayTail           string `json:"display_tail"`
	MaxConcurrency        int64  `json:"max_concurrency"`
	MaxRPM                int64  `json:"max_rpm"`
	ConcurrencyOverflow   string `json:"concurrency_overflow"`
	RPMOverflow           string `json:"rpm_overflow"`
	ConcurrencyQueueLimit int64  `json:"concurrency_queue_limit"`
	RPMQueueLimit         int64  `json:"rpm_queue_limit"`
}

type AdminBindingCandidate struct {
	ServiceProjection
	BindingMarkers
	DonationKeyID   string          `json:"donation_key_id"`
	DonationID      string          `json:"donation_id"`
	Source          CandidateSource `json:"source"`
	UpstreamModelID string          `json:"upstream_model_id"`
	SourceTypes     []string        `json:"source_types"`
}

type StewardCandidateSource struct {
	ConnectorType         string `json:"connector_type"`
	CanonicalBaseURL      string `json:"canonical_base_url"`
	DisplayHead           string `json:"display_head"`
	DisplayTail           string `json:"display_tail"`
	MaxConcurrency        int64  `json:"max_concurrency"`
	MaxRPM                int64  `json:"max_rpm"`
	ConcurrencyOverflow   string `json:"concurrency_overflow"`
	RPMOverflow           string `json:"rpm_overflow"`
	ConcurrencyQueueLimit int64  `json:"concurrency_queue_limit"`
	RPMQueueLimit         int64  `json:"rpm_queue_limit"`
}

type StewardBindingCandidate struct {
	ServiceProjection
	BindingMarkers
	DonationKeyID   string                 `json:"donation_key_id"`
	DonationID      string                 `json:"donation_id"`
	Source          StewardCandidateSource `json:"source"`
	UpstreamModelID string                 `json:"upstream_model_id"`
	SourceTypes     []string               `json:"source_types"`
}

type AdminBinding struct {
	Targets         []BindingTarget `json:"targets"`
	ID              string          `json:"id"`
	Ord             int             `json:"ord"`
	DonationKeyID   string          `json:"donation_key_id"`
	DonationID      string          `json:"donation_id"`
	Source          CandidateSource `json:"source"`
	UpstreamModelID string          `json:"upstream_model_id"`
	SourceTypes     []string        `json:"source_types"`
}

type StewardBinding struct {
	Targets         []BindingTarget        `json:"targets"`
	ID              string                 `json:"id"`
	Ord             int                    `json:"ord"`
	DonationKeyID   string                 `json:"donation_key_id"`
	DonationID      string                 `json:"donation_id"`
	Source          StewardCandidateSource `json:"source"`
	UpstreamModelID string                 `json:"upstream_model_id"`
	SourceTypes     []string               `json:"source_types"`
}

type AdminBindings struct {
	Coverage        []InterfaceCoverage `json:"coverage,omitempty"`
	Bindings        []AdminBinding      `json:"bindings"`
	BindingRevision string              `json:"binding_revision"`
}

type StewardBindings struct {
	CanReorder      *bool               `json:"can_reorder,omitempty"`
	Coverage        []InterfaceCoverage `json:"coverage,omitempty"`
	Bindings        []StewardBinding    `json:"bindings"`
	BindingRevision string              `json:"binding_revision"`
}

type TokenPricesInput struct {
	UncachedInput   string `json:"uncached_input"`
	CacheWriteInput string `json:"cache_write_input"`
	CacheReadInput  string `json:"cache_read_input"`
	Output          string `json:"output"`
}

type PricingInput struct {
	UserModalities  *ModalityPricingInput `json:"user_modalities,omitempty"`
	DonorModalities *ModalityPricingInput `json:"donor_modalities,omitempty"`
	LongContext     *LongContextInput     `json:"long_context,omitempty"`
	ContextPenalty  *ContextPenaltyInput  `json:"context_penalty,omitempty"`
	Mode            string                `json:"mode"`
	UserPrice       *string               `json:"user_price,omitempty"`
	DonorReward     *string               `json:"donor_reward,omitempty"`
	UserPrices      *TokenPricesInput     `json:"user_prices,omitempty"`
	DonorRewards    *TokenPricesInput     `json:"donor_rewards,omitempty"`
}

type DiscountInput struct {
	Enabled bool   `json:"enabled"`
	Percent int    `json:"percent"`
	StartAt *int64 `json:"start_at"`
	EndAt   *int64 `json:"end_at"`
}

type DiscountPatchInput struct {
	Enabled *bool
	Percent *int
	StartAt **int64
	EndAt   **int64
}

type ModelCreate struct {
	AutoIgnoreUnsupportedParameters bool                    `json:"auto_ignore_unsupported_parameters"`
	CloudflareProxyEnabled          bool                    `json:"cloudflare_proxy_enabled"`
	RecurringDiscount               *charitydiscount.Config `json:"recurring_discount,omitempty"`
	SessionHeaders                  []sessionheader.Config  `json:"session_headers,omitempty"`
	ModelTypes                      modeltype.Set           `json:"model_types,omitempty"`
	TransportRule                   transportpolicy.Rule    `json:"transport_rule,omitempty"`
	RolePolicy                      *rolepolicy.Policy      `json:"role_policy,omitempty"`
	IsMainstream                    bool                    `json:"is_mainstream"`
	ExcludedRequestFields           []string                `json:"excluded_request_fields,omitempty"`
	TokenReserveCredits             *string                 `json:"token_reserve_credits,omitempty"`
	AllowedLevels                   []int                   `json:"allowed_levels,omitempty"`
	PublicDescription               string                  `json:"public_description,omitempty"`
	RouteStrategy                   string                  `json:"route_strategy,omitempty"`
	AffinityTTLSeconds              *int                    `json:"affinity_ttl_seconds,omitempty"`
	Provider                        string                  `json:"provider"`
	Model                           string                  `json:"model"`
	Enabled                         bool                    `json:"enabled"`
	Pricing                         PricingInput            `json:"pricing"`
	Discount                        DiscountInput           `json:"discount"`
	FlattenToolCalls                bool                    `json:"flatten_tool_calls"`
}

type ModelPatch struct {
	AutoIgnoreUnsupportedParameters *bool                   `json:"auto_ignore_unsupported_parameters,omitempty"`
	CloudflareProxyEnabled          *bool                   `json:"cloudflare_proxy_enabled,omitempty"`
	RecurringDiscount               *charitydiscount.Config `json:"recurring_discount,omitempty"`
	SessionHeaders                  *[]sessionheader.Config `json:"session_headers,omitempty"`
	ModelTypes                      *modeltype.Set          `json:"model_types,omitempty"`
	TransportRule                   *transportpolicy.Rule   `json:"transport_rule,omitempty"`
	RolePolicy                      *rolepolicy.Policy      `json:"role_policy,omitempty"`
	IsMainstream                    *bool                   `json:"is_mainstream,omitempty"`
	ExcludedRequestFields           *[]string               `json:"excluded_request_fields,omitempty"`
	TokenReserveCredits             **string                `json:"token_reserve_credits,omitempty"`
	AllowedLevels                   *[]int                  `json:"allowed_levels,omitempty"`
	PublicDescription               *string                 `json:"public_description,omitempty"`
	RouteStrategy                   *string                 `json:"route_strategy,omitempty"`
	AffinityTTLSeconds              *int                    `json:"affinity_ttl_seconds,omitempty"`
	ExpectedRevision                string                  `json:"expected_revision"`
	Provider                        *string                 `json:"provider,omitempty"`
	Model                           *string                 `json:"model,omitempty"`
	Enabled                         *bool                   `json:"enabled,omitempty"`
	Pricing                         *PricingInput           `json:"pricing,omitempty"`
	Discount                        *DiscountPatchInput
	FlattenToolCalls                *bool `json:"flatten_tool_calls,omitempty"`
}

type ModelDelete struct {
	ExpectedRevision string `json:"expected_revision"`
	Confirmation     string `json:"confirmation"`
}

type BindingSelection struct {
	Targets         []BindingTargetInput `json:"targets,omitempty"`
	DonationKeyID   string               `json:"donation_key_id"`
	UpstreamModelID string               `json:"upstream_model_id"`
}

type BindingBatch struct {
	ExpectedBindingRevision string             `json:"expected_binding_revision"`
	Selections              []BindingSelection `json:"selections"`
}

type BindingBatchReceipt struct {
	ModelID         string `json:"model_id"`
	BindingRevision string `json:"binding_revision"`
	AddedCount      string `json:"added_count"`
	BindingCount    string `json:"binding_count"`
}

type BindingOrder struct {
	Response                string   `json:"response,omitempty"`
	ExpectedBindingRevision string   `json:"expected_binding_revision"`
	Order                   []string `json:"order"`
}

type BindingDelete struct {
	Response                string `json:"response,omitempty"`
	ExpectedBindingRevision string `json:"expected_binding_revision"`
}

type CandidateQuery struct {
	omitBindingMarkers bool
	IncludeBound       bool
	KeyState           string
	maintenanceScope   charityscope.Scope
	DonationID         int64
	DonationKeyID      int64
	Source             string
	Query              string
	AfterKeyID         int64
	AfterModelID       string
	Limit              int
}

// RuntimeCandidate is a frozen, credential-free candidate. String/log
// formatting is always redacted because its safe routing facts are still not a
// caller projection.
type RuntimeCandidate struct {
	Authorization     routing.TargetAuthorization
	NativeServices    connectorcontract.NativeServiceSet
	TargetOrder       int
	Order             int
	WeightDenominator int64
	BindingID         int64
	DonationKeyID     int64
	EndpointID        int64
	EndpointKeyID     int64
	ConnectorType     connectorcontract.Type
	CanonicalBaseURL  string
	UpstreamModelID   string
	Policy            connectorcontract.AttemptPolicy
}

func (RuntimeCandidate) String() string   { return "[redacted charity candidate]" }
func (RuntimeCandidate) GoString() string { return "[redacted charity candidate]" }
func (RuntimeCandidate) LogValue() slog.Value {
	return slog.StringValue("[redacted charity candidate]")
}

func (candidate RuntimeCandidate) ClaimCandidate() claim.Candidate {
	return claim.Candidate{
		Authorization: candidate.Authorization,
		EndpointID:    candidate.EndpointID, EndpointKeyID: candidate.EndpointKeyID,
		ConnectorType: candidate.ConnectorType, CanonicalBaseURL: candidate.CanonicalBaseURL,
		UpstreamModelID: candidate.UpstreamModelID, Policy: candidate.Policy,
	}
}

type RuntimeSnapshot struct {
	CloudflareProxyEnabled bool
	ModelTypes             modeltype.Set
	TransportRule          transportpolicy.Rule
	RolePolicy             rolepolicy.Policy
	Revision               int64
	ModelID                int64
	RouteStrategy          string
	Provider               string
	Model                  string
	FullName               string
	FlattenToolCalls       bool
	ReservedMilli          int64
	candidates             []RuntimeCandidate
}

// RuntimePreflight carries only candidate-free logical, policy, and caller
// eligibility facts. It intentionally has no endpoint, key, donation, health,
// quota, or binding field.
type RuntimePreflight struct {
	CloudflareProxyEnabled bool
	ModelTypes             modeltype.Set
	TransportRule          transportpolicy.Rule
	RolePolicy             rolepolicy.Policy
	Revision               int64
	ModelID                int64
	Provider               string
	Model                  string
	FullName               string
	FlattenToolCalls       bool
	ReservedMilli          int64
}

type AvailableModel struct {
	ModelID   int64
	Provider  string
	FullName  string
	CreatedAt int64
}

func (snapshot RuntimeSnapshot) Candidates() []RuntimeCandidate {
	return append([]RuntimeCandidate(nil), snapshot.candidates...)
}

func (RuntimeSnapshot) String() string   { return "[redacted charity routing snapshot]" }
func (RuntimeSnapshot) GoString() string { return "[redacted charity routing snapshot]" }
func (RuntimeSnapshot) LogValue() slog.Value {
	return slog.StringValue("[redacted charity routing snapshot]")
}

type roleKind string

const (
	roleAdmin   roleKind = "admin"
	roleSteward roleKind = "level6"
)

type roleContext struct {
	kind    roleKind
	actorID int64
}

type finalRoleTx interface {
	beginRoleTx(context.Context, roleKind, int64) (*sql.Tx, int64, error)
}

var _ http.Handler = http.HandlerFunc(nil)
