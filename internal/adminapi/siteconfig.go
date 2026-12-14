package adminapi

// Site configuration registry: the authoritative known-key set for runtime
// site_config values, plus the typed parse/validate/read helpers. Only the
// keys below (and the alert_prefs_* namespace) exist; any other key is
// strictly not_found on read and write. Text is bounded and
// control-character-free; integers are canonical decimal and range-checked;
// locale values are exactly "zh" or "en". Values never carry secrets or
// upstream material by construction.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/waiting-here/NonbiriAPI/internal/antiabuse"
	"github.com/waiting-here/NonbiriAPI/internal/credits"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
	"github.com/waiting-here/NonbiriAPI/internal/egress"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/fishing"
	fishingconfig "github.com/waiting-here/NonbiriAPI/internal/game/fishing/config"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/ratelimit"
	"github.com/waiting-here/NonbiriAPI/internal/requestbody"
)

// Known site_config keys (the authoritative set enforced by the handler).
const (
	KeyDiscordRegisteredUserGateExempt = "discord_registered_user_gate_exempt"
	KeyMFARequiredLevel1               = "mfa_required_level_1"
	KeyMFARequiredLevel2               = "mfa_required_level_2"
	KeyMFARequiredLevel3               = "mfa_required_level_3"
	KeyMFARequiredLevel4               = "mfa_required_level_4"
	KeyMFARequiredLevel5               = "mfa_required_level_5"
	KeyMFARequiredLevel6               = "mfa_required_level_6"

	KeySiteName                       = "site_name"
	KeySiteLogoURL                    = "site_logo_url"
	KeyLegalPrivacyOverrideZh         = "legal_privacy_override_zh"
	KeyLegalPrivacyOverrideEn         = "legal_privacy_override_en"
	KeyLegalTermsOverrideZh           = "legal_terms_override_zh"
	KeyLegalTermsOverrideEn           = "legal_terms_override_en"
	KeyLegalAuthoritativeLocale       = "legal_authoritative_locale"
	KeyCharityDonationNoticeZh        = "charity_donation_notice_zh"
	KeyCharityDonationNoticeEn        = "charity_donation_notice_en"
	KeyDefaultEndpointLimit           = "default_endpoint_limit"
	KeyDefaultEndpointKeyLimit        = "default_endpoint_key_limit"
	KeyDefaultModelLimit              = "default_model_limit"
	KeyDefaultBindingLimit            = "default_binding_limit"
	KeyDefaultConcurrencyPerUser      = "default_concurrency_per_user"
	KeyDefaultLightConcurrencyPerUser = "default_light_concurrency_per_user"
	KeyDefaultRPMPerUser              = "default_rpm_per_user"
	KeyDefaultLightRPMPerUser         = "default_light_rpm_per_user"
	KeyGlobalRPMPerUser               = "global_rpm_per_user"
	KeyGlobalRPM                      = "global_rpm"
	KeyModelRequestBodyLimitMiB       = requestbody.ConfigKey
	KeyDefaultPerEndpointConc         = "default_per_endpoint_concurrency"
	KeyEgressGlobalConc               = "egress_global_concurrency"
	KeyDiscordAccessRules             = discordgate.ConfigKey
	KeyOAuthStartRateLimit            = "oauth_start_rate_limit"
	KeyOAuthStartRateWindowSecs       = "oauth_start_rate_window_seconds"
	KeyOAuthStartRatePenaltySecs      = "oauth_start_rate_penalty_seconds"
	KeyMaintenanceMode                = "maintenance_mode"
	KeyRegistrationOpen               = "registration_open"
	KeyArtworkR18Disabled             = "artwork_r18_disabled"
	// KeySiteTimezoneOffsetMinutes is nullable: unset (JSON null) means the
	// site timezone has never been configured and must never be mistaken for
	// an explicit UTC (0). It is frozen once any checkin/activity data exists.
	KeySiteTimezoneOffsetMinutes = "site_timezone_offset_minutes"
	// Level promotion thresholds (implementation contract §4.1): canonical
	// non-negative decimal credit strings; "0" (the default, also shown while
	// unset) disables that level's automatic promotion. The enabled chain must
	// be strictly increasing in level order; the cross-validation and the write
	// share one repository transaction.
	KeyLevelThreshold2Milli = "level_threshold_2_milli"
	KeyLevelThreshold3Milli = "level_threshold_3_milli"
	KeyLevelThreshold4Milli = "level_threshold_4_milli"
	// Check-in switch and economy thresholds (implementation contract §4.1).
	// checkin_mode is the frozen three-way switch: enabled / level_gated
	// (only effective level >= 3 may check in) / disabled (the default). The
	// two award bounds are a cross-validated pair: PATCHing either validates
	// min <= max against the other key's current value in ONE transaction.
	KeyCheckinMode                  = "checkin_mode"
	KeyCheckinMutuallyExclusive     = "checkin_mutually_exclusive"
	KeyCheckinAwardMinMilli         = "checkin_award_min_milli"
	KeyCheckinAwardMaxMilli         = "checkin_award_max_milli"
	KeyCreditsCapMilli              = "credits_cap_milli"
	KeyGameCheckinMode              = "game_checkin_mode"
	KeyGameCheckinAwardMinMilli     = "game_checkin_award_min_milli"
	KeyGameCheckinAwardMaxMilli     = "game_checkin_award_max_milli"
	KeyGameCreditsCapMilli          = "game_credits_cap_milli"
	KeyGameFishingRakePlatform      = "game_fishing_rake_platform_bp"
	KeyGameFishingRakeWelfare       = "game_fishing_rake_welfare_bp"
	KeyGameFishingRakeThursday      = "game_fishing_rake_thursday_bp"
	KeyGameFishingBlueFishChanceBPS = "game_fishing_blue_fish_chance_bps"
	KeyGameFishingMilkCrabChanceBPS = "game_fishing_milk_crab_chance_bps"
	// Charity / donation switches (implementation contract §4.1). Both default
	// to off: the charity system and donation intake stay closed until the
	// administrator opens them. They have no runtime singleton — every
	// business transaction reads the authoritative site_config snapshot.
	KeyCharityEnabled        = "charity_enabled"
	KeyDonationAcceptEnabled = "donation_accept_enabled"
	// KeyCharityTokenReserveMilli is OPTIONAL like the timezone offset: unset
	// (JSON null) means no global default. Per-token models without a custom
	// reserve then fail closed at routing. It must never be mistaken for 0.
	KeyCharityTokenReserveMilli      = "charity_token_reserve_milli"
	KeyAnthropicDefaultMaxTokens     = "anthropic_default_max_tokens"
	KeyGatewayUserAttributionEnabled = "gateway_user_attribution_enabled"
	KeyNonStreamKeepaliveEnabled     = "non_stream_keepalive_enabled"
	KeyNonStreamKeepaliveInterval    = "non_stream_keepalive_interval_seconds"
	KeyAnnouncementEpoch             = "announcement_epoch"
	KeyLevelDisplayName1             = "level_display_name_1"
	KeyLevelDisplayName2             = "level_display_name_2"
	KeyLevelDisplayName3             = "level_display_name_3"
	KeyLevelDisplayName4             = "level_display_name_4"
	KeyLevelDisplayName5             = "level_display_name_5"
	KeyLevelDisplayName6             = "level_display_name_6"
	KeyRequestErrorBodyBudgetMiB     = "request_error_body_budget_mib"
	KeyRequestHeaderBudgetMiB        = "request_header_budget_mib"
	KeyActivitiesEnabled             = "activities_enabled"
	KeyActivityWelfareEnabled        = "activity_welfare_enabled"
	KeyActivityWelfareThreshold      = "activity_welfare_threshold_milli"
	KeyActivityWelfareCap            = "activity_welfare_cap_milli"
	KeyActivityThursdayEnabled       = "activity_thursday_enabled"
	KeyActivityLoanEnabled           = "activity_loan_enabled"
	KeyActivityLoanTiers             = "activity_loan_tiers"
	KeyActivityLoanA                 = "activity_loan_a_milli"
	KeyActivityLoanB                 = "activity_loan_b_milli"
	KeyGameLinkLinkEnabled           = "game_linklink_enabled"
	KeyGameLinkLink6x8Enabled        = "game_linklink_6x8_enabled"
	KeyGameLinkLink8x8Enabled        = "game_linklink_8x8_enabled"
	KeyGameLinkLink10x10Enabled      = "game_linklink_10x10_enabled"
	KeyGameLinkLink6x8Price          = "game_linklink_6x8_price_milli"
	KeyGameLinkLink8x8Price          = "game_linklink_8x8_price_milli"
	KeyGameLinkLink10x10Price        = "game_linklink_10x10_price_milli"
	KeyGameRPSEnabled                = "game_rps_enabled"
	KeyGameRPSQuickEnabled           = "game_rps_quick_enabled"
	KeyGameRPSStandardEnabled        = "game_rps_standard_enabled"
	KeyGameRPSDeathmatchEnabled      = "game_rps_deathmatch_enabled"
	KeyGameRPSQuickB                 = "game_rps_quick_b_milli"
	KeyGameRPSStandardB              = "game_rps_standard_b_milli"
	KeyGameRPSDeathmatchB            = "game_rps_deathmatch_b_milli"
	KeyReportPendingTTLSeconds       = "report_pending_ttl_seconds"
	KeyGamesEnabled                  = game.GamesEnabledKey
	KeyGameFishingEnabled            = fishingconfig.FishingEnabledKey
	KeyGameFishingBaitWormPrice      = fishingconfig.FishingWormPriceMilliKey
	KeyGameFishingBaitLurePrice      = fishingconfig.FishingLurePriceMilliKey
	KeyGameFishingBaitPremiumPrice   = fishingconfig.FishingPremiumPriceMilliKey
	KeyGameFishingRTP                = fishingconfig.FishingStandardRTPKey
	KeyGameFishingRTPPremium         = fishingconfig.FishingPremiumRTPKey
	KeyGameFishingTreasureBottle     = fishingconfig.FishingTreasureBottleMultiplierKey
	KeyGameFishingTreasureClover     = fishingconfig.FishingTreasureCloverMultiplierKey
	KeyGameFishingTreasureShell      = fishingconfig.FishingTreasureShellMultiplierKey
	// Anti-abuse policy keys are process-independent values; the policy rail
	// reads them authoritatively for each relevant event.
	KeyRPMBanThreshold                  = antiabuse.KeyRPMBanThreshold
	KeyRPMBanWindowSeconds              = antiabuse.KeyRPMBanWindowSeconds
	KeyRPMBanDurationSeconds            = antiabuse.KeyRPMBanDurationSeconds
	KeyRedemptionBanThreshold           = antiabuse.KeyRedemptionBanThreshold
	KeyRedemptionBanWindowSeconds       = antiabuse.KeyRedemptionBanWindowSeconds
	KeyRedemptionBanDurationSeconds     = antiabuse.KeyRedemptionBanDurationSeconds
	KeyCharityMinChars                  = antiabuse.KeyCharityMinChars
	KeyCharityViolationDeductMilli      = antiabuse.KeyCharityViolationDeductMilli
	KeyCharityViolationBanSeconds       = antiabuse.KeyCharityViolationBanSeconds
	KeyCharityViolationWindowSeconds    = antiabuse.KeyCharityViolationWindowSeconds
	KeyCharityViolationBanThreshold     = antiabuse.KeyCharityViolationBanThreshold
	KeyCharityViolationWindowBanSeconds = antiabuse.KeyCharityViolationWindowBanSeconds
	KeyCharitySuspendWindowSeconds      = antiabuse.KeyCharitySuspendWindowSeconds
	KeyCharitySuspendThreshold          = antiabuse.KeyCharitySuspendThreshold
	KeyCharitySuspendDurationSeconds    = antiabuse.KeyCharitySuspendDurationSeconds
	alertPrefsPrefix                    = "alert_prefs_"
)

// Value bounds. RPM caps share the limiter's bounded event-store ceiling
// (ratelimit's default maxEvents), so every accepted value can be applied to
// the runtime controller without failing.
const (
	maxSiteNameBytes      = 256
	maxSiteLogoURLBytes   = 2048
	maxLegalOverrideBytes = 65536

	maxAlertPrefsBytes    = 512
	maxSiteConfigKeyLen   = 128 // mirrors the repository site_config key bound
	maxResourceLimitValue = 10000
	maxRPMValue           = 4096
	maxConcurrencyValue   = 100000
	// OAuth start admission bounds. The per-IP limit stays below the ratelimit
	// IPThrottle default MaxHitsPerKey (4096) so a live reconfigure can never
	// exceed the bounded per-key hit store; the window/penalty ceilings are one
	// hour, well beyond the ten-minute OAuth state TTL but still finite.
	maxOAuthStartRateLimit       = 1000
	maxOAuthStartRateWindowSecs  = 3600
	maxOAuthStartRatePenaltySecs = 3600
	maxAntiAbuseSeconds          = int(db.MaxBanDurationSeconds)
	maxAntiAbuseThreshold        = 4096
	maxCharityMinChars           = antiabuse.MaxCharityContentRuneCount
	maxTokenLimit                = 2147483647
	maxDonationNoticeBytes       = 8192
)

type valueKind int

const (
	kindText valueKind = iota
	kindLocale
	kindLocaleOpt // "zh" | "en" | "" — an optional locale selector
	kindInt
	kindBool          // a toggle stored as the canonical "1"/"0"
	kindMultilineText // text that preserves newlines/tabs (legal overrides)
	// kindTimezoneOffset is a nullable int with its own validation (multiple
	// of 30 in [-720,+840]) and an atomic immutability guard; GET returns
	// JSON null while unset.
	kindTimezoneOffset
	// kindAmount is a canonical non-negative decimal credit string (the economy
	// wire form). GET projects a JSON string (the key's documented default
	// while unset or when a stored row is corrupt); PATCH accepts only the
	// canonical form and converts it to raw milli-credits for storage.
	kindAmount
	// kindEnum is a closed string enumeration (see keySpec.allowed). GET
	// projects the stored value when it is a member and the documented default
	// otherwise; PATCH accepts exactly the member strings.
	kindEnum
	// kindOptionalAmount is a nullable canonical non-negative decimal credit
	// string (the economy wire form) with no documented default:
	// GET projects JSON null while unset or corrupt, and PATCH accepts only a
	// canonical positive string, so an explicit zero can never blur into the
	// unset state (and vice versa).
	kindOptionalAmount
	// kindOptionalInt is absent on the raw wire when no row exists. PATCH
	// accepts a canonical JSON integer or null; null removes the override.
	kindOptionalInt
	// kindOpaqueID is a read-only canonical 128-bit OID projected as text.
	kindOpaqueID
)

type keySpec struct {
	kind       valueKind
	min, max   int
	def        int  // int keys: effective default when unset
	allowEmpty bool // text keys: "" is a valid value (blank pauses the gate)
	maxRunes   int  // optional Unicode-scalar bound in addition to max bytes
	// defAmount is the amount keys' documented default in milli-credits,
	// projected while unset or when a stored row is corrupt.
	defAmount int64
	// allowed is the closed member set of a kindEnum key; defStr is its
	// documented default (projected while unset or corrupt).
	allowed []string
	defStr  string
}

var defaultFishingConfig = fishing.DefaultConfig()

func mustDefaultFishingAmount(bait fishing.Bait) int64 {
	raw, ok := defaultFishingConfig.BaitPricesMilli[bait]
	value, err := credits.ParseAmount(raw)
	if !ok || err != nil || value < fishing.MinimumBaitPriceMilli {
		panic("invalid built-in fishing bait price")
	}
	return value
}

func mustDefaultFishingMultiplier(species string) int {
	value, ok := defaultFishingConfig.TreasureMultipliers[species]
	if !ok || value < fishing.MinimumTreasureMultiplier || value > fishing.MaximumTreasureMultiplier {
		panic("invalid built-in fishing treasure multiplier")
	}
	return value
}

// knownSiteConfig maps every exact known key to its typed spec.
var knownSiteConfig = func() map[string]keySpec {
	known := map[string]keySpec{
		KeyDiscordRegisteredUserGateExempt: {kind: kindBool, def: 0},
		KeyArtworkR18Disabled:              {kind: kindBool, def: 1},

		KeySiteName:                       {kind: kindText, allowEmpty: false, max: maxSiteNameBytes},
		KeySiteLogoURL:                    {kind: kindText, allowEmpty: true, max: maxSiteLogoURLBytes},
		KeyLegalPrivacyOverrideZh:         {kind: kindMultilineText, allowEmpty: true, max: maxLegalOverrideBytes},
		KeyLegalPrivacyOverrideEn:         {kind: kindMultilineText, allowEmpty: true, max: maxLegalOverrideBytes},
		KeyLegalTermsOverrideZh:           {kind: kindMultilineText, allowEmpty: true, max: maxLegalOverrideBytes},
		KeyLegalTermsOverrideEn:           {kind: kindMultilineText, allowEmpty: true, max: maxLegalOverrideBytes},
		KeyCharityDonationNoticeZh:        {kind: kindMultilineText, allowEmpty: true, max: maxDonationNoticeBytes},
		KeyCharityDonationNoticeEn:        {kind: kindMultilineText, allowEmpty: true, max: maxDonationNoticeBytes},
		KeyLegalAuthoritativeLocale:       {kind: kindLocaleOpt},
		KeyDefaultEndpointLimit:           {kind: kindInt, min: 0, max: maxResourceLimitValue, def: db.DefaultEndpointLimit},
		KeyDefaultEndpointKeyLimit:        {kind: kindInt, min: 1, max: maxResourceLimitValue, def: db.DefaultEndpointKeyLimit},
		KeyDefaultModelLimit:              {kind: kindInt, min: 1, max: maxResourceLimitValue, def: db.DefaultModelLimit},
		KeyDefaultBindingLimit:            {kind: kindInt, min: 1, max: maxResourceLimitValue, def: db.DefaultBindingLimit},
		KeyDefaultRPMPerUser:              {kind: kindInt, min: 1, max: maxRPMValue, def: ratelimit.DefaultRPMPerUserLimit},
		KeyDefaultConcurrencyPerUser:      {kind: kindInt, min: 1, max: db.MaxUserConcurrencyLimit, def: db.DefaultUserConcurrencyLimit},
		KeyDefaultLightConcurrencyPerUser: {kind: kindInt, min: 1, max: db.MaxUserConcurrencyLimit, def: db.DefaultUserLightConcurrencyLimit},
		KeyDefaultLightRPMPerUser:         {kind: kindInt, min: 1, max: maxRPMValue, def: ratelimit.DefaultRPMLightPerUserLimit},
		KeyGlobalRPMPerUser:               {kind: kindInt, min: 1, max: maxRPMValue, def: ratelimit.DefaultRPMPerUserLimit},
		KeyGlobalRPM:                      {kind: kindInt, min: 1, max: maxRPMValue, def: ratelimit.DefaultRPMGlobalLimit},
		KeyModelRequestBodyLimitMiB:       {kind: kindInt, min: 1, max: requestbody.MaximumMiB, def: requestbody.DefaultMiB},
		KeyDefaultPerEndpointConc:         {kind: kindInt, min: 1, max: maxConcurrencyValue, def: egress.DefaultPerEndpointConcurrency},
		KeyEgressGlobalConc:               {kind: kindInt, min: 1, max: maxConcurrencyValue, def: egress.DefaultGlobalConcurrency},
		KeyDiscordAccessRules:             {kind: kindText, allowEmpty: true, max: discordgate.MaxBytes},
		KeyOAuthStartRateLimit:            {kind: kindInt, min: 0, max: maxOAuthStartRateLimit, def: ratelimit.DefaultOAuthStartRateLimit},
		KeyOAuthStartRateWindowSecs:       {kind: kindInt, min: 1, max: maxOAuthStartRateWindowSecs, def: ratelimit.DefaultOAuthStartRateWindowSeconds},
		KeyOAuthStartRatePenaltySecs:      {kind: kindInt, min: 0, max: maxOAuthStartRatePenaltySecs, def: ratelimit.DefaultOAuthStartRatePenaltySeconds},
		KeyMaintenanceMode:                {kind: kindBool, def: 0},
		KeyMFARequiredLevel1:              {kind: kindBool, def: 0},
		KeyMFARequiredLevel2:              {kind: kindBool, def: 0},
		KeyMFARequiredLevel3:              {kind: kindBool, def: 0},
		KeyMFARequiredLevel4:              {kind: kindBool, def: 0},
		KeyMFARequiredLevel5:              {kind: kindBool, def: 0},
		KeyMFARequiredLevel6:              {kind: kindBool, def: 0},

		KeyRegistrationOpen:              {kind: kindBool, def: 1},
		KeyGatewayUserAttributionEnabled: {kind: kindBool, def: 0},
		KeyNonStreamKeepaliveEnabled:     {kind: kindBool, def: 0},
		KeyNonStreamKeepaliveInterval:    {kind: kindInt, min: 5, max: 120, def: 60},
		KeySiteTimezoneOffsetMinutes:     {kind: kindTimezoneOffset},
		KeyLevelThreshold2Milli:          {kind: kindAmount},
		KeyLevelThreshold3Milli:          {kind: kindAmount},
		KeyLevelThreshold4Milli:          {kind: kindAmount},
		KeyCheckinMode: {kind: kindEnum,
			allowed: []string{db.CheckinModeEnabled, db.CheckinModeLevelGated, db.CheckinModeDisabled},
			defStr:  db.CheckinModeDisabled},
		KeyCheckinAwardMinMilli:             {kind: kindAmount, defAmount: db.DefaultCheckinAwardMinMilli},
		KeyCheckinMutuallyExclusive:         {kind: kindBool, def: 0},
		KeyCheckinAwardMaxMilli:             {kind: kindAmount, defAmount: db.DefaultCheckinAwardMaxMilli},
		KeyCreditsCapMilli:                  {kind: kindAmount, defAmount: db.DefaultCreditsCapMilli},
		KeyGameCheckinMode:                  {kind: kindEnum, allowed: []string{db.CheckinModeEnabled, db.CheckinModeLevelGated, db.CheckinModeDisabled}, defStr: db.CheckinModeDisabled},
		KeyGameCheckinAwardMinMilli:         {kind: kindAmount, defAmount: db.DefaultCheckinAwardMinMilli},
		KeyGameCheckinAwardMaxMilli:         {kind: kindAmount, defAmount: db.DefaultCheckinAwardMaxMilli},
		KeyGameCreditsCapMilli:              {kind: kindAmount, defAmount: db.DefaultCreditsCapMilli},
		KeyGameFishingRakePlatform:          {kind: kindInt, min: 0, max: 9999, def: 100},
		KeyGameFishingRakeWelfare:           {kind: kindInt, min: 0, max: 9999, def: 100},
		KeyGameFishingRakeThursday:          {kind: kindInt, min: 0, max: 9999, def: 100},
		KeyGameFishingBlueFishChanceBPS:     {kind: kindInt, min: 0, max: 10000, def: 1000},
		KeyGameFishingMilkCrabChanceBPS:     {kind: kindInt, min: 0, max: 10000, def: 1000},
		KeyCharityEnabled:                   {kind: kindBool, def: 0},
		KeyDonationAcceptEnabled:            {kind: kindBool, def: 0},
		KeyCharityTokenReserveMilli:         {kind: kindOptionalAmount},
		KeyAnthropicDefaultMaxTokens:        {kind: kindOptionalInt, min: 1, max: maxTokenLimit, def: 65536},
		KeyAnnouncementEpoch:                {kind: kindOpaqueID},
		KeyLevelDisplayName1:                {kind: kindText, allowEmpty: true, maxRunes: 64, defStr: "Lv. 1"},
		KeyLevelDisplayName2:                {kind: kindText, allowEmpty: true, maxRunes: 64, defStr: "Lv. 2"},
		KeyLevelDisplayName3:                {kind: kindText, allowEmpty: true, maxRunes: 64, defStr: "Lv. 3"},
		KeyLevelDisplayName4:                {kind: kindText, allowEmpty: true, maxRunes: 64, defStr: "Lv. 4"},
		KeyLevelDisplayName5:                {kind: kindText, allowEmpty: true, maxRunes: 64, defStr: "见习协管"},
		KeyLevelDisplayName6:                {kind: kindText, allowEmpty: true, maxRunes: 64, defStr: "Lv. 6"},
		KeyRequestErrorBodyBudgetMiB:        {kind: kindInt, min: 1, max: 65536, def: 1024},
		KeyRequestHeaderBudgetMiB:           {kind: kindInt, min: 1, max: 65536, def: 1024},
		KeyActivitiesEnabled:                {kind: kindBool},
		KeyActivityWelfareEnabled:           {kind: kindBool},
		KeyActivityWelfareThreshold:         {kind: kindAmount},
		KeyActivityWelfareCap:               {kind: kindAmount},
		KeyActivityThursdayEnabled:          {kind: kindBool},
		KeyActivityLoanEnabled:              {kind: kindBool},
		KeyActivityLoanTiers:                {kind: kindText, max: 256, defStr: `["10000","100000","1000000"]`},
		KeyActivityLoanA:                    {kind: kindAmount, defAmount: 900},
		KeyActivityLoanB:                    {kind: kindAmount, defAmount: 1300},
		KeyGameLinkLinkEnabled:              {kind: kindBool},
		KeyGameLinkLink6x8Enabled:           {kind: kindBool},
		KeyGameLinkLink8x8Enabled:           {kind: kindBool},
		KeyGameLinkLink10x10Enabled:         {kind: kindBool},
		KeyGameLinkLink6x8Price:             {kind: kindAmount},
		KeyGameLinkLink8x8Price:             {kind: kindAmount},
		KeyGameLinkLink10x10Price:           {kind: kindAmount},
		KeyGameRPSEnabled:                   {kind: kindBool},
		KeyGameRPSQuickEnabled:              {kind: kindBool},
		KeyGameRPSStandardEnabled:           {kind: kindBool},
		KeyGameRPSDeathmatchEnabled:         {kind: kindBool},
		KeyGameRPSQuickB:                    {kind: kindAmount},
		KeyGameRPSStandardB:                 {kind: kindAmount},
		KeyGameRPSDeathmatchB:               {kind: kindAmount},
		KeyReportPendingTTLSeconds:          {kind: kindInt, min: 1, max: 259200, def: 86400},
		KeyGamesEnabled:                     {kind: kindBool, def: 0},
		KeyGameFishingEnabled:               {kind: kindBool, def: 0},
		KeyGameFishingBaitWormPrice:         {kind: kindAmount, defAmount: mustDefaultFishingAmount(fishing.BaitWorm)},
		KeyGameFishingBaitLurePrice:         {kind: kindAmount, defAmount: mustDefaultFishingAmount(fishing.BaitLure)},
		KeyGameFishingBaitPremiumPrice:      {kind: kindAmount, defAmount: mustDefaultFishingAmount(fishing.BaitPremium)},
		KeyGameFishingRTP:                   {kind: kindInt, min: fishing.MinimumRTPPercent, max: fishing.MaximumRTPPercent, def: defaultFishingConfig.StandardRTPPercent},
		KeyGameFishingRTPPremium:            {kind: kindInt, min: fishing.MinimumRTPPercent, max: fishing.MaximumRTPPercent, def: defaultFishingConfig.PremiumRTPPercent},
		KeyGameFishingTreasureBottle:        {kind: kindInt, min: fishing.MinimumTreasureMultiplier, max: fishing.MaximumTreasureMultiplier, def: mustDefaultFishingMultiplier("bottle")},
		KeyGameFishingTreasureClover:        {kind: kindInt, min: fishing.MinimumTreasureMultiplier, max: fishing.MaximumTreasureMultiplier, def: mustDefaultFishingMultiplier("clover")},
		KeyGameFishingTreasureShell:         {kind: kindInt, min: fishing.MinimumTreasureMultiplier, max: fishing.MaximumTreasureMultiplier, def: mustDefaultFishingMultiplier("shell")},
		KeyRPMBanThreshold:                  {kind: kindInt, min: 0, max: maxAntiAbuseThreshold, def: antiabuse.DefaultRPMBanThreshold},
		KeyRPMBanWindowSeconds:              {kind: kindInt, min: 1, max: maxAntiAbuseSeconds, def: int(antiabuse.DefaultViolationWindow.Seconds())},
		KeyRPMBanDurationSeconds:            {kind: kindInt, min: 1, max: maxAntiAbuseSeconds, def: int(antiabuse.DefaultRPMBanDuration.Seconds())},
		KeyRedemptionBanThreshold:           {kind: kindInt, min: 0, max: maxAntiAbuseThreshold, def: antiabuse.DefaultRedemptionBanThreshold},
		KeyRedemptionBanWindowSeconds:       {kind: kindInt, min: 1, max: maxAntiAbuseSeconds, def: int(antiabuse.DefaultRedemptionBanWindow.Seconds())},
		KeyRedemptionBanDurationSeconds:     {kind: kindInt, min: 1, max: maxAntiAbuseSeconds, def: int(antiabuse.DefaultRedemptionBanDuration.Seconds())},
		KeyCharityMinChars:                  {kind: kindInt, min: 0, max: maxCharityMinChars, def: antiabuse.DefaultCharityMinChars},
		KeyCharityViolationDeductMilli:      {kind: kindAmount, defAmount: 0},
		KeyCharityViolationBanSeconds:       {kind: kindInt, min: 0, max: maxAntiAbuseSeconds, def: 0},
		KeyCharityViolationWindowSeconds:    {kind: kindInt, min: 1, max: maxAntiAbuseSeconds, def: int(antiabuse.DefaultViolationWindow.Seconds())},
		KeyCharityViolationBanThreshold:     {kind: kindInt, min: 0, max: maxAntiAbuseThreshold, def: 0},
		KeyCharityViolationWindowBanSeconds: {kind: kindInt, min: 0, max: maxAntiAbuseSeconds, def: 0},
		KeyCharitySuspendWindowSeconds:      {kind: kindInt, min: 1, max: maxAntiAbuseSeconds, def: int(antiabuse.DefaultSuspendWindow.Seconds())},
		KeyCharitySuspendThreshold:          {kind: kindInt, min: 0, max: maxAntiAbuseThreshold, def: 0},
		KeyCharitySuspendDurationSeconds:    {kind: kindInt, min: 0, max: maxAntiAbuseSeconds, def: 0},
	}
	for _, mode := range []string{"quick", "standard", "deathmatch"} {
		for _, cut := range []string{"platform", "welfare", "thursday"} {
			known["game_rps_"+mode+"_"+cut+"_bp"] = keySpec{kind: kindInt, min: 0, max: 9999, def: 100}
		}
		known["game_rps_"+mode+"_queue_seconds"] = keySpec{kind: kindInt, min: 30, max: 120, def: 120}
		known["game_rps_"+mode+"_gesture_seconds"] = keySpec{kind: kindInt, min: 5, max: 20, def: 20}
		known["game_rps_"+mode+"_dealer_seconds"] = keySpec{kind: kindInt, min: 5, max: 15, def: 15}
		known["game_rps_"+mode+"_follower_seconds"] = keySpec{kind: kindInt, min: 5, max: 15, def: 15}
	}
	addDuelKeySpecs(known)
	addBlackjackKeySpecs(known)
	addPermanentGameKeySpecs(known)
	return known
}()

// knownSiteConfigKey reports whether key is in the authoritative set
// (including the alert_prefs_* namespace). Keys longer than the repository
// bound can never be stored and are not known.
func knownSiteConfigKey(key string) bool {
	if len(key) > maxSiteConfigKeyLen {
		return false
	}
	if _, ok := knownSiteConfig[key]; ok {
		return true
	}
	return strings.HasPrefix(key, alertPrefsPrefix) && len(key) > len(alertPrefsPrefix)
}

func isLegalOverrideKey(key string) bool {
	switch key {
	case KeyLegalPrivacyOverrideZh, KeyLegalPrivacyOverrideEn, KeyLegalTermsOverrideZh, KeyLegalTermsOverrideEn:
		return true
	default:
		return false
	}
}

func isGameConfigKey(key string) bool {
	switch key {
	case KeyGameCheckinMode, KeyGameCheckinAwardMinMilli, KeyGameCheckinAwardMaxMilli, KeyGameCreditsCapMilli:
		return false
	default:
		return key == KeyGamesEnabled || strings.HasPrefix(key, "game_")
	}
}

func isActivityConfigKey(key string) bool {
	return key == KeyActivitiesEnabled || strings.HasPrefix(key, "activity_")
}

func isReadOnlyConfigKey(key string) bool {
	return key == KeyAnnouncementEpoch
}

func isSpecializedConfigKey(key string) bool {
	return key == KeyMaintenanceMode || isReadOnlyConfigKey(key) || isGameConfigKey(key) || isActivityConfigKey(key)
}

// textMaxFor returns the byte bound for a text key.
func textMaxFor(key string) int {
	if spec, ok := knownSiteConfig[key]; ok && (spec.kind == kindText || spec.kind == kindMultilineText) {
		if spec.max > 0 {
			return spec.max
		}
	}
	if strings.HasPrefix(key, alertPrefsPrefix) {
		return maxAlertPrefsBytes
	}
	return maxSiteNameBytes
}

func textMaxRunesFor(key string) int {
	if spec, ok := knownSiteConfig[key]; ok {
		return spec.maxRunes
	}
	return 0
}

func validConfigTextWithRunes(value string, maxBytes, maxRunes int) bool {
	if (maxBytes > 0 && len(value) > maxBytes) || !utf8.ValidString(value) ||
		(maxRunes > 0 && utf8.RuneCountInString(value) > maxRunes) {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || r == 0x7f {
			return false
		}
	}
	return true
}

func validConfigText(value string, maxBytes int) bool {
	return validConfigTextWithRunes(value, maxBytes, 0)
}

func normalizeMultilineText(value string) string {
	return strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n")
}

func validMultilineText(value string, maxBytes int) bool {
	if len(value) > maxBytes || !utf8.ValidString(value) {
		return false
	}
	for _, r := range value {
		if (unicode.IsControl(r) || r == 0x7f) && r != '\n' && r != '\r' && r != '\t' {
			return false
		}
	}
	return true
}

// parseCanonicalInt accepts exactly the canonical decimal form of an integer
// (no sign, no leading zeros, no surrounding whitespace).
func parseCanonicalInt(raw string) (int, error) {
	if raw == "" {
		return 0, errors.New("configuration value is empty")
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return 0, err
	}
	if strconv.FormatInt(int64(n), 10) != raw {
		return 0, errors.New("configuration value is not a canonical integer")
	}
	return n, nil
}

const (
	// adminAmountScale is the fixed conversion between the administrator's
	// display-credit wire value and the raw milli-credit storage value.
	adminAmountScale   int64 = 1000
	maxAdminAmountText       = 32
)

// parseAdminWireAmount parses the administrator/API credit representation and
// returns raw milli-credits. The wire grammar is deliberately narrower than
// a general number: 0 or a non-zero integer, optionally followed by one to
// three fractional decimal digits. It rejects signs, exponents, leading
// zeros, a trailing decimal point, and values above the raw M bound.
func parseAdminWireAmount(raw string) (int64, error) {
	if raw == "" || len(raw) > maxAdminAmountText {
		return 0, errors.New("amount is not canonical")
	}

	wholeText, fractionText := raw, ""
	if dot := strings.IndexByte(raw, '.'); dot >= 0 {
		if strings.IndexByte(raw[dot+1:], '.') >= 0 {
			return 0, errors.New("amount is not canonical")
		}
		wholeText, fractionText = raw[:dot], raw[dot+1:]
		if fractionText == "" || len(fractionText) > 3 {
			return 0, errors.New("amount is not canonical")
		}
	}
	if wholeText == "" || (len(wholeText) > 1 && wholeText[0] == '0') {
		return 0, errors.New("amount is not canonical")
	}
	for i := 0; i < len(wholeText); i++ {
		if wholeText[i] < '0' || wholeText[i] > '9' {
			return 0, errors.New("amount is not canonical")
		}
	}
	for i := 0; i < len(fractionText); i++ {
		if fractionText[i] < '0' || fractionText[i] > '9' {
			return 0, errors.New("amount is not canonical")
		}
	}

	whole, err := strconv.ParseInt(wholeText, 10, 64)
	if err != nil || whole < 0 {
		return 0, errors.New("amount is not canonical")
	}
	fraction := int64(0)
	for i := 0; i < len(fractionText); i++ {
		fraction = fraction*10 + int64(fractionText[i]-'0')
	}
	for len(fractionText) < 3 {
		fraction *= 10
		fractionText += "0"
	}
	if whole > (db.MaxMoneyMilli-fraction)/adminAmountScale {
		return 0, errors.New("amount is out of range")
	}
	return whole*adminAmountScale + fraction, nil
}

// formatAdminWireAmount renders raw milli-credits as a display-credit string,
// trimming only insignificant trailing fractional zeroes. The caller passes
// values already bounded by the storage contract.
func formatAdminWireAmount(raw int64) string {
	if raw < 0 {
		return ""
	}
	whole := raw / adminAmountScale
	fraction := raw % adminAmountScale
	if fraction == 0 {
		return strconv.FormatInt(whole, 10)
	}
	text := strconv.FormatInt(whole, 10) + "." + strconv.FormatInt(fraction+adminAmountScale, 10)[1:]
	text = strings.TrimRight(text, "0")
	return text
}

// parseCanonicalBool accepts exactly the canonical stored form of a toggle:
// the bytes "1" (enabled) or "0" (disabled). Any other value — including
// "true"/"false", surrounding whitespace, or an empty string — is an error, so
// a corrupted or non-canonical row can never silently flip the runtime
// singleton in an unexpected direction. Unlike parseCanonicalInt it does not
// trim surrounding whitespace: the stored form is byte-exact.
func parseCanonicalBool(raw string) (bool, error) {
	switch raw {
	case "1":
		return true, nil
	case "0":
		return false, nil
	default:
		return false, errors.New("configuration value is not a canonical boolean")
	}
}

// typedSiteConfigValue converts a stored site_config string into the wire
// value for a known key. Int keys fall back to the documented default when
// unset or when a stored value is not a canonical integer in range, so a
// manually corrupted row never breaks the read path; text keys fall back to
// "" when out of bounds. alert_prefs_* keys are bounded text.
func typedSiteConfigValue(key, stored string) any {
	if spec, ok := knownSiteConfig[key]; ok {
		switch spec.kind {
		case kindInt:
			if n, err := parseCanonicalInt(stored); err == nil && n >= spec.min && n <= spec.max {
				return n
			}
			return spec.def
		case kindBool:
			if stored == "1" {
				return true
			}
			if stored == "0" {
				return false
			}
			return spec.def != 0
		case kindLocale:
			if stored == "zh" || stored == "en" {
				return stored
			}
			return ""
		case kindLocaleOpt:
			if stored == "zh" || stored == "en" {
				return stored
			}
			return ""
		case kindTimezoneOffset:
			// Unset or a manually corrupted row projects as null: the admin
			// station must see "not configured", never a fabricated default.
			if n, err := parseCanonicalInt(stored); err == nil && db.ValidSiteTimezoneOffset(n) {
				return n
			}
			return nil
		case kindAmount:
			// Unset or a corrupt row projects as the key's documented default
			// (level thresholds read "0" = that promotion is disabled; the
			// check-in keys read their frozen defaults). A stored negative
			// value can never pass the write path.
			if v, err := credits.ParseAmount(stored); err == nil && v >= 0 && v <= db.MaxMoneyMilli {
				return formatAdminWireAmount(v)
			}
			return formatAdminWireAmount(spec.defAmount)
		case kindEnum:
			// Unset or a non-member row projects as the documented default:
			// fail closed, never an implicit enabled state.
			for _, allowed := range spec.allowed {
				if stored == allowed {
					return stored
				}
			}
			return spec.defStr

		case kindOptionalAmount:
			// Unset or a corrupt row projects as null: the admin station must
			// see "not configured" (which keeps every per-token charity model
			// disabled), never a fabricated default or an implicit zero.
			if v, perr := credits.ParseAmount(stored); perr == nil && v > 0 && v <= db.MaxMoneyMilli {
				return formatAdminWireAmount(v)
			}
			return nil
		case kindOptionalInt:
			if n, err := parseCanonicalInt(stored); err == nil && n >= spec.min && n <= spec.max {
				return n
			}
			return nil
		case kindOpaqueID:
			if db.ValidateOpaqueID(stored, "b1e_") {
				return stored
			}
			return ""
		case kindMultilineText:
			stored = normalizeMultilineText(stored)
			if validMultilineText(stored, textMaxFor(key)) {
				return stored
			}
			return ""
		default:
			if validConfigTextWithRunes(stored, textMaxFor(key), textMaxRunesFor(key)) {
				return stored
			}
			return ""
		}
	}
	if strings.HasPrefix(key, alertPrefsPrefix) {
		if validConfigText(stored, maxAlertPrefsBytes) {
			return stored
		}
		return ""
	}
	return nil
}

// validateSiteConfigValue checks a JSON request value against the key's typed
// spec and returns the canonical stored string. A non-JSON type, an
// out-of-range or non-integral number, or an out-of-bounds text is
// invalid_request. JSON null is always rejected: clearing an int cap is
// expressed through the per-user/user-level NULL semantics, clearing a text
// value is expressed as "", and the timezone offset cannot be cleared at all
// once configured.
func validateSiteConfigValue(key string, raw json.RawMessage) (string, httperr.Error) {
	invalid := httperr.New(httperr.CodeInvalidRequest, "invalid configuration value")
	if key == KeyDiscordAccessRules {
		var value string
		if json.Unmarshal(raw, &value) != nil || string(bytes.TrimSpace(raw)) == "null" {
			return "", invalid
		}
		if value == "" {
			return "", httperr.Error{}
		}
		p, err := discordgate.Parse(value)
		if err != nil {
			return "", invalid
		}
		b, err := json.Marshal(p)
		if err != nil || len(b) > discordgate.MaxBytes {
			return "", invalid
		}
		return string(b), httperr.Error{}
	}
	if spec, ok := knownSiteConfig[key]; ok {
		switch spec.kind {
		case kindInt:
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.UseNumber()
			var decoded any
			if err := dec.Decode(&decoded); err != nil {
				return "", invalid
			}
			num, ok := decoded.(json.Number)
			if !ok {
				return "", invalid
			}
			n, err := num.Int64()
			if err != nil || strconv.FormatInt(n, 10) != num.String() {
				return "", invalid
			}
			if n < int64(spec.min) || n > int64(spec.max) {
				return "", invalid
			}
			return num.String(), httperr.Error{}
		case kindBool:
			var value bool
			if err := json.Unmarshal(raw, &value); err != nil {
				return "", invalid
			}
			if value {
				return "1", httperr.Error{}
			}
			return "0", httperr.Error{}
		case kindLocale:
			var value string
			if err := json.Unmarshal(raw, &value); err != nil || (value != "zh" && value != "en") {
				return "", invalid
			}
			return value, httperr.Error{}
		case kindLocaleOpt:
			var value string
			if err := json.Unmarshal(raw, &value); err != nil || (value != "" && value != "zh" && value != "en") {
				return "", invalid
			}
			return value, httperr.Error{}
		case kindTimezoneOffset:
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.UseNumber()
			var decoded any
			if err := dec.Decode(&decoded); err != nil {
				return "", invalid
			}
			num, ok := decoded.(json.Number)
			if !ok {
				return "", invalid
			}
			// Parse directly to the platform's int width before validating. A
			// ParseInt(64) followed by int(n) could wrap a large, otherwise
			// canonical JSON integer into a valid offset on a 32-bit build.
			n, err := strconv.Atoi(num.String())
			if err != nil || strconv.Itoa(n) != num.String() || !db.ValidSiteTimezoneOffset(n) {
				return "", invalid
			}
			return strconv.Itoa(n), httperr.Error{}
		case kindAmount:
			var value string
			if err := json.Unmarshal(raw, &value); err != nil {
				return "", invalid
			}
			// Canonical non-negative decimal credit string only: no exponent,
			// "+", leading zeros, whitespace or negative amount. Convert the
			// display value to raw milli-credits exactly once at this boundary.
			n, err := parseAdminWireAmount(value)
			if err != nil || n < 0 || n > db.MaxMoneyMilli || !validBlackjackAmount(key, n) ||
				(key == KeyActivityLoanA && (n < 1 || n > 999)) ||
				(key == KeyActivityLoanB && n < 1001) ||
				((isFishingBaitPriceKey(key) || isDuelTicketKey(key) || isBlackjackAmountKey(key)) && n < 1) {
				return "", invalid
			}
			return strconv.FormatInt(n, 10), httperr.Error{}
		case kindEnum:
			var value string
			if err := json.Unmarshal(raw, &value); err != nil {
				return "", invalid
			}
			for _, allowed := range spec.allowed {
				if value == allowed {
					return value, httperr.Error{}
				}
			}
			return "", invalid
		case kindOptionalAmount:
			{
				var value string
				if err := json.Unmarshal(raw, &value); err != nil {
					return "", invalid
				}
				// Canonical positive decimal string only: null is rejected (the
				// unset state is expressed by never writing the key), and zero is
				// rejected so it can never masquerade as a configured reserve.
				n, perr := parseAdminWireAmount(value)
				if perr != nil || n <= 0 || n > db.MaxMoneyMilli {
					return "", invalid
				}
				return strconv.FormatInt(n, 10), httperr.Error{}
			}
		case kindOptionalInt:
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.UseNumber()
			var decoded any
			if err := dec.Decode(&decoded); err != nil {
				return "", invalid
			}
			num, ok := decoded.(json.Number)
			if !ok {
				return "", invalid
			}
			n, err := num.Int64()
			if err != nil || strconv.FormatInt(n, 10) != num.String() || n < int64(spec.min) || n > int64(spec.max) {
				return "", invalid
			}
			return num.String(), httperr.Error{}
		case kindOpaqueID:
			return "", httperr.New(httperr.CodeConflict, "configuration key is read-only")
		case kindMultilineText:
			var value string
			if err := json.Unmarshal(raw, &value); err != nil {
				return "", invalid
			}
			value = normalizeMultilineText(value)
			if !validMultilineText(value, textMaxFor(key)) {
				return "", invalid
			}
			return value, httperr.Error{}
		default:
			var value string
			if err := json.Unmarshal(raw, &value); err != nil ||
				!validConfigTextWithRunes(value, textMaxFor(key), textMaxRunesFor(key)) {
				return "", invalid
			}
			if !spec.allowEmpty && value == "" {
				return "", invalid
			}
			return value, httperr.Error{}
		}
	}
	if strings.HasPrefix(key, alertPrefsPrefix) {
		var value string
		if err := json.Unmarshal(raw, &value); err != nil || !validConfigText(value, maxAlertPrefsBytes) {
			return "", invalid
		}
		return value, httperr.Error{}
	}
	return "", httperr.New(httperr.CodeNotFound, "configuration key not found")
}

// PublicSiteConfig is the display-safe projection needed on every user page.
type PublicSiteConfig struct {
	SiteName                 string `json:"site_name"`
	SiteLogoURL              string `json:"site_logo_url"`
	CharityDonationNoticeZh  string `json:"charity_donation_notice_zh"`
	CharityDonationNoticeEn  string `json:"charity_donation_notice_en"`
	LegalAuthoritativeLocale string `json:"legal_authoritative_locale"`
	MaintenanceMode          bool   `json:"maintenance_mode"`
	RegistrationOpen         bool   `json:"registration_open"`
	ArtworkR18Disabled       bool   `json:"artwork_r18_disabled"`
	AnnouncementEpoch        string `json:"announcement_epoch"`
}

// PublicConfig includes the complete legal text for the document pages and
// the authenticated administrator bootstrap. Both responses stay flat.
type PublicConfig struct {
	PublicSiteConfig
	LegalPrivacyOverrideZh string `json:"legal_privacy_override_zh"`
	LegalPrivacyOverrideEn string `json:"legal_privacy_override_en"`
	LegalTermsOverrideZh   string `json:"legal_terms_override_zh"`
	LegalTermsOverrideEn   string `json:"legal_terms_override_en"`
}

func publicConfigString(values map[string]string, key string) string {
	value, _ := typedSiteConfigValue(key, values[key]).(string)
	return value
}

func publicConfigBool(values map[string]string, key string) bool {
	value, _ := typedSiteConfigValue(key, values[key]).(bool)
	return value
}

func buildPublicSiteConfig(values map[string]string) PublicSiteConfig {
	return PublicSiteConfig{
		SiteName:                 publicConfigString(values, KeySiteName),
		SiteLogoURL:              publicConfigString(values, KeySiteLogoURL),
		CharityDonationNoticeZh:  publicConfigString(values, KeyCharityDonationNoticeZh),
		CharityDonationNoticeEn:  publicConfigString(values, KeyCharityDonationNoticeEn),
		LegalAuthoritativeLocale: publicConfigString(values, KeyLegalAuthoritativeLocale),
		MaintenanceMode:          publicConfigBool(values, KeyMaintenanceMode),
		RegistrationOpen:         publicConfigBool(values, KeyRegistrationOpen),
		ArtworkR18Disabled:       publicConfigBool(values, KeyArtworkR18Disabled),
		AnnouncementEpoch:        publicConfigString(values, KeyAnnouncementEpoch),
	}
}

func buildPublicConfig(values map[string]string) PublicConfig {
	return PublicConfig{
		PublicSiteConfig:       buildPublicSiteConfig(values),
		LegalPrivacyOverrideZh: publicConfigString(values, KeyLegalPrivacyOverrideZh),
		LegalPrivacyOverrideEn: publicConfigString(values, KeyLegalPrivacyOverrideEn),
		LegalTermsOverrideZh:   publicConfigString(values, KeyLegalTermsOverrideZh),
		LegalTermsOverrideEn:   publicConfigString(values, KeyLegalTermsOverrideEn),
	}
}

// ReadPublicConfig returns the display-only site_config subset for
// unauthenticated callers (the user station bootstrap). It reads every
// stored row but projects only the concrete DTO above through the same typed
// helper as the admin read path, so a manually corrupted or unknown row can
// never leak. A missing store yields the inherited effective fallbacks.
func ReadPublicConfig(store *db.Store) (PublicConfig, error) {
	return ReadPublicConfigContext(context.Background(), store)
}

func publicConfigValues(ctx context.Context, store *db.Store) (map[string]string, error) {
	if store == nil {
		return nil, nil
	}
	return store.GetAllSiteConfigValuesContext(ctx)
}

// ReadPublicSiteConfigContext skips processing the four legal documents.
func ReadPublicSiteConfigContext(ctx context.Context, store *db.Store) (PublicSiteConfig, error) {
	values, err := publicConfigValues(ctx, store)
	if err != nil {
		return PublicSiteConfig{}, err
	}
	return buildPublicSiteConfig(values), nil
}

// ReadPublicConfigContext stops waiting for the read pool when the caller leaves.
func ReadPublicConfigContext(ctx context.Context, store *db.Store) (PublicConfig, error) {
	values, err := publicConfigValues(ctx, store)
	if err != nil {
		return PublicConfig{}, err
	}
	return buildPublicConfig(values), nil
}
