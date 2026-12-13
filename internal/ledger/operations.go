package ledger

import "slices"

// operationRule is the single registry for operation/source relationships and
// audit dimensions. Adding an operation does not rebuild stored ledger facts.
type operationRule struct {
	source           sourceType
	channel          string
	behavior         string
	reason           bool
	donation         bool
	allowNoPostings  bool
	positiveSequence bool
	duel             bool
}

var operationRules = map[Kind]operationRule{
	KindFishingPayout:        {source: sourceFishingBatch, channel: "fishing", behavior: "settlement"},
	KindBlackjackPayout:      {source: sourceBlackjackPayment, channel: "blackjack", behavior: "settlement"},
	KindPlatformIssue:        {source: sourceOperation, channel: "treasury", behavior: "issue", reason: true},
	KindPlatformRetire:       {source: sourceOperation, channel: "treasury", behavior: "retirement", reason: true},
	KindPlatformExchange:     {source: sourceOperation, channel: "treasury", behavior: "exchange", reason: true},
	KindFundDeposit:          {source: sourceOperation, channel: "treasury", behavior: "transfer", reason: true},
	KindFundReturn:           {source: sourceOperation, channel: "treasury", behavior: "transfer", reason: true},
	KindPoolTransfer:         {source: sourceOperation, channel: "treasury", behavior: "transfer", reason: true},
	KindSiteReward:           {source: sourceOperation, channel: "site_reward", behavior: "reward", reason: true},
	KindRedemptionCode:       {source: sourceOperation, channel: "redemption_code", behavior: "reward", reason: true},
	KindAttendanceTier:       {source: sourceOperation, channel: "attendance", behavior: "reward", reason: true},
	KindFundedSiteReward:     {source: sourceOperation, channel: "site_reward", behavior: "fund_payout", reason: true},
	KindFundedRedemptionCode: {source: sourceOperation, channel: "redemption_code", behavior: "fund_payout", reason: true},
	KindCharityRetirement:    {source: sourceOperation, channel: "charity", behavior: "retirement", reason: true},
	KindRewardGrant:          {source: sourceOperation, channel: "admin", behavior: "adjustment", reason: true},
	KindAdminUserAdjustment:  {source: sourceOperation, channel: "admin", behavior: "adjustment", reason: true, donation: true, allowNoPostings: true},
	KindAdminPoolAdjustment:  {source: sourceOperation, channel: "admin", behavior: "adjustment", reason: true},
	KindAccountDeleteZero:    {source: sourceOperation, channel: "account", behavior: "deletion", allowNoPostings: true},
	KindCheckinAward:         {source: sourceOperation, channel: "checkin", behavior: "award"},
	KindAntiAbusePenalty:     {source: sourceOperation, channel: "penalty", behavior: "penalty", reason: true, allowNoPostings: true},
	KindWelfareClaim:         {source: sourceOperation, channel: "welfare", behavior: "payout"},
	KindThursdayContribution: {source: sourceOperation, channel: "thursday", behavior: "contribution"},
	KindThursdayPayout:       {source: sourceOperation, channel: "thursday", behavior: "payout"},
	KindThursdayFinalize:     {source: sourcePeriod, channel: "thursday", behavior: "transfer"},
	KindForwardReserve:       {source: sourceLogicalRequest, channel: "api", behavior: "reserve"},
	KindForwardSettle:        {source: sourceLogicalRequest, channel: "api", behavior: "settlement"},
	KindForwardRelease:       {source: sourceLogicalRequest, channel: "api", behavior: "refund"},
	KindCharityReserve:       {source: sourceLogicalRequest, channel: "charity", behavior: "reserve"},
	KindCharitySettle:        {source: sourceLogicalRequest, channel: "charity", behavior: "settlement"},
	KindCharityRelease:       {source: sourceLogicalRequest, channel: "charity", behavior: "refund"},
	KindDonorReward:          {source: sourceDispatchClaim, channel: "donation", behavior: "reward", donation: true},
	KindFishingReserve:       {source: sourceFishingBatch, channel: "fishing", behavior: "reserve"},
	KindFishingSettle:        {source: sourceFishingBatch, channel: "fishing", behavior: "settlement"},
	KindFishingRelease:       {source: sourceFishingBatch, channel: "fishing", behavior: "refund"},
	KindLinkLinkEntry:        {source: sourceLinkLinkSession, channel: "linklink", behavior: "fee"},
	KindLinkLinkRefund:       {source: sourceLinkLinkSession, channel: "linklink", behavior: "refund"},
	KindRPSRefund:            {source: sourceRPSSession, channel: "rps", behavior: "refund"},
	KindRPSQueueReserve:      {source: sourceRPSQueue, channel: "rps", behavior: "reserve"},
	KindRPSQueueRelease:      {source: sourceRPSQueue, channel: "rps", behavior: "refund"},
	KindRPSSessionStart:      {source: sourceRPSSession, channel: "rps", behavior: "transfer"},
	KindRPSRoundCut:          {source: sourceRPSSession, channel: "rps", behavior: "fee", positiveSequence: true},
	KindRPSTerminal:          {source: sourceRPSSession, channel: "rps", behavior: "settlement"},
	KindDuelQueueReserve:     {source: sourceDuelQueue, behavior: "reserve", duel: true},
	KindDuelQueueRelease:     {source: sourceDuelQueue, behavior: "refund", duel: true},
	KindDuelSessionStart:     {source: sourceDuelSession, behavior: "transfer", duel: true},
	KindDuelTerminal:         {source: sourceDuelSession, behavior: "settlement", duel: true},
	KindAITicket:             {source: sourceDuelSession, behavior: "reserve", duel: true},
	KindAITerminal:           {source: sourceDuelSession, behavior: "settlement", duel: true},
	KindBlackjackReserve:     {source: sourceBlackjackPayment, channel: "blackjack", behavior: "reserve"},
	KindBlackjackSettle:      {source: sourceBlackjackPayment, channel: "blackjack", behavior: "settlement"},
	KindBlackjackRelease:     {source: sourceBlackjackPayment, channel: "blackjack", behavior: "refund"},
	KindCatchTicket:          {source: sourceCatchSession, channel: "steadycatch", behavior: "fee"},
	KindBlueWhaleTicket:      {source: sourceBlueWhaleSession, channel: "bluewhale", behavior: "fee"},
	KindCatchRefund:          {source: sourceCatchSession, channel: "steadycatch", behavior: "refund"},
	KindBlueWhaleRefund:      {source: sourceBlueWhaleSession, channel: "bluewhale", behavior: "refund"},
	KindCatchReward:          {source: sourceCatchSession, channel: "steadycatch", behavior: "reward"},
	KindBlueWhaleBadgeReward: {source: sourceOperation, channel: "bluewhale", behavior: "reward", donation: true, allowNoPostings: true},
	KindBlueWhaleReward:      {source: sourceBlueWhaleSession, channel: "bluewhale", behavior: "reward"},
	KindGameOnboardingReward: {source: sourceOperation, channel: "onboarding", behavior: "reward"},
	KindActivityLoan:         {source: sourceOperation, channel: "loan", behavior: "exchange"},
	KindActivityExchange:     {source: sourceOperation, channel: "picture_book", behavior: "exchange"},
	KindImageReserve:         {source: sourceImageTask, channel: "picture_book", behavior: "reserve"},
	KindImageSettle:          {source: sourceImageTask, channel: "picture_book", behavior: "settlement"},
	KindImageRefund:          {source: sourceImageTask, channel: "picture_book", behavior: "refund"},
	KindImageDeleteFinalize:  {source: sourceImageTask, channel: "picture_book", behavior: "deletion"},
	KindInactivityDecay:      {source: sourceOperation, channel: "inactivity", behavior: "decay"},
	KindFatFishUnlock:        {source: sourceOperation, channel: "fat_fish", behavior: "fee"},
	KindFatFishTicket:        {source: sourceOperation, channel: "fat_fish", behavior: "fee"},
	KindFatFishReward:        {source: sourceOperation, channel: "fat_fish", behavior: "reward"},
	KindFatFishRefund:        {source: sourceOperation, channel: "fat_fish", behavior: "refund"},
	KindWhaleFeedPurchase:    {source: sourceOperation, channel: "whale_haven", behavior: "fee"},
	KindWhaleExchange:        {source: sourceOperation, channel: "whale_haven", behavior: "exchange"},
	KindLakeEntry:            {source: sourceOperation, channel: "lake_notes", behavior: "fee"},
	KindLakeExchange:         {source: sourceOperation, channel: "lake_notes", behavior: "exchange"},
	KindLakeCollectionReward: {source: sourceOperation, channel: "lake_notes", behavior: "reward", donation: true, allowNoPostings: true},
	KindGachaTicketPurchase:  {source: sourceOperation, channel: "gacha", behavior: "exchange"},
	KindGachaThemeReward:     {source: sourceOperation, channel: "gacha", behavior: "reward", donation: true, allowNoPostings: true},
}

func sourceTypeForKind(kind Kind) (sourceType, bool) {
	rule, ok := operationRules[kind]
	return rule.source, ok
}

// RegisteredKinds returns a stable copy of the supported operation identities.
func RegisteredKinds() []Kind {
	kinds := make([]Kind, 0, len(operationRules))
	for kind := range operationRules {
		kinds = append(kinds, kind)
	}
	slices.Sort(kinds)
	return kinds
}
