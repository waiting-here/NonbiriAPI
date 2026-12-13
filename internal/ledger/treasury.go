package ledger

// NewPlatformAdjustment changes one platform asset and the matching external
// balance. Escrow account codes never satisfy platformRole.
func NewPlatformAdjustment(meta Meta, platformID, externalID int64, asset Asset, delta Amount, reason string) (Plan, error) {
	if meta.ActorUserID <= 0 || platformID <= 0 || externalID <= 0 || (asset != General && asset != Game) || delta.IsZero() || !validReason(reason) {
		return Plan{}, ErrInvalidPlan
	}
	kind := KindPlatformIssue
	if delta.Sign() < 0 {
		kind = KindPlatformRetire
	}
	p, err := operationPlan(meta, kind)
	if err != nil {
		return Plan{}, err
	}
	p.spec.reason = reason
	return p.add(roleForAsset(platformRole(platformID), asset), delta).add(roleForAsset(externalRole(externalID), asset), negate(delta)), nil
}

// NewPlatformExchange records both halves of a 1:1 conversion. The signed
// general-credit change fixes the opposite game-credit change.
func NewPlatformExchange(meta Meta, platform, external AccountPair, generalDelta Amount, reason string) (Plan, error) {
	if meta.ActorUserID <= 0 || !platform.valid() || !external.valid() || generalDelta.IsZero() || !validReason(reason) {
		return Plan{}, ErrInvalidPlan
	}
	p, err := operationPlan(meta, KindPlatformExchange)
	if err != nil {
		return Plan{}, err
	}
	p.spec.reason = reason
	return p.add(platformRole(platform.General), generalDelta).
		add(externalRole(external.General), negate(generalDelta)).
		add(roleForAsset(platformRole(platform.Game), Game), negate(generalDelta)).
		add(roleForAsset(externalRole(external.Game), Game), generalDelta), nil
}

// NewFundTransfer moves existing general credits, with no external posting.
// A positive delta funds awards. A negative delta returns unreserved funds.
func NewFundTransfer(meta Meta, platformID, poolID int64, poolDelta Amount, reason string) (Plan, error) {
	kind := KindFundDeposit
	if poolDelta.Sign() < 0 {
		kind = KindFundReturn
	}
	return transferGeneral(meta, kind, platformID, poolID, poolDelta, reason)
}

// NewPoolTransfer moves general credits between platform holdings and one
// shared pool. A positive delta credits that pool. No credits are issued.
func NewPoolTransfer(meta Meta, platformID, poolID int64, poolDelta Amount, reason string) (Plan, error) {
	return transferGeneral(meta, KindPoolTransfer, platformID, poolID, poolDelta, reason)
}

func transferGeneral(meta Meta, kind Kind, platformID, poolID int64, poolDelta Amount, reason string) (Plan, error) {
	if meta.ActorUserID <= 0 || platformID <= 0 || poolID <= 0 || platformID == poolID || poolDelta.IsZero() || !validReason(reason) {
		return Plan{}, ErrInvalidPlan
	}
	p, err := operationPlan(meta, kind)
	if err != nil {
		return Plan{}, err
	}
	p.spec.reason = reason
	return p.add(platformRole(platformID), negate(poolDelta)).add(poolRole(poolID), poolDelta), nil
}
