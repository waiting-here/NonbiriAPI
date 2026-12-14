package ledger

// NewCampaignGrant keeps staff-issued, redeemed and attendance rewards
// separate. Only an earmarked general-credit award uses a pool as its source.
func NewCampaignGrant(meta Meta, kind Kind, walletID, sourceID int64, asset Asset, amount Amount, reason string) (Plan, error) {
	if walletID <= 0 || sourceID <= 0 || !asset.valid() || !validAssetAmount(asset, amount) || !positive(amount) || !validPrimitive(amount) || !validReason(reason) {
		return Plan{}, ErrInvalidPlan
	}
	var source accountRole
	switch kind {
	case KindSiteReward, KindRedemptionCode, KindAttendanceTier:
		source = roleForAsset(externalRole(sourceID), asset)
	case KindFundedSiteReward, KindFundedRedemptionCode:
		if asset != General {
			return Plan{}, ErrInvalidPlan
		}
		source = poolRole(sourceID)
	default:
		return Plan{}, ErrInvalidPlan
	}
	p, err := operationPlan(meta, kind)
	if err != nil {
		return Plan{}, err
	}
	p.spec.reason = reason
	return p.add(roleForAsset(userRole(walletID), asset), amount).add(source, negate(amount)), nil
}

// NewCharityRetirement removes already collected credits. A batch is an
// aggregate and may exceed the single-request limit. No user is charged here.
func NewCharityRetirement(meta Meta, platformID, externalID int64, amount Amount, reason string) (Plan, error) {
	if meta.ActorUserID != 0 || platformID <= 0 || externalID <= 0 || !positive(amount) || !validReason(reason) {
		return Plan{}, ErrInvalidPlan
	}
	p, err := operationPlan(meta, KindCharityRetirement)
	if err != nil {
		return Plan{}, err
	}
	p.spec.reason = reason
	return p.add(platformRole(platformID), negate(amount)).add(externalRole(externalID), amount), nil
}
