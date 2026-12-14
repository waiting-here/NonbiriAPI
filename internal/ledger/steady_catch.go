package ledger

import "github.com/waiting-here/NonbiriAPI/internal/db"

// Catch tickets use game credits first, with the exact split frozen by the session.
func NewCatchTicket(meta Meta, id string, wallets, platforms AccountPair, payment Payment) (Plan, error) {
	return newSoloTicket(KindCatchTicket, sourceCatchSession, meta, id, wallets, platforms, payment)
}

func NewBlueWhaleTicket(meta Meta, id string, wallets, platforms AccountPair, payment Payment) (Plan, error) {
	return newSoloTicket(KindBlueWhaleTicket, sourceBlueWhaleSession, meta, id, wallets, platforms, payment)
}

func newSoloTicket(kind Kind, source sourceType, meta Meta, id string, wallets, platforms AccountPair, payment Payment) (Plan, error) {
	total, err := paymentTotal(payment)
	if err != nil || !validPrimitive(total) || !positive(total) || meta.ActorUserID <= 0 || !wallets.valid() || !platforms.valid() {
		return Plan{}, ErrInvalidPlan
	}
	p, err := newPlan(meta, kind, source, id, db.U128{})
	if err != nil {
		return Plan{}, err
	}
	p = p.add(userRole(wallets.General), negate(payment.General)).add(platformRole(platforms.General), payment.General).
		add(roleForAsset(userRole(wallets.Game), Game), negate(payment.Game)).add(roleForAsset(platformRole(platforms.Game), Game), payment.Game)
	return requirePaymentAvailable(p, wallets, payment), nil
}

func NewCatchRefund(meta Meta, id string, wallets, platforms AccountPair, payment Payment) (Plan, error) {
	return newSoloRefund(KindCatchRefund, sourceCatchSession, CatchSessionReservation, meta, id, wallets, platforms, payment)
}

func NewBlueWhaleRefund(meta Meta, id string, wallets, platforms AccountPair, payment Payment) (Plan, error) {
	plan, err := newSoloRefund(KindBlueWhaleRefund, sourceBlueWhaleSession, BlueWhaleSessionReservation, meta, id, wallets, platforms, payment)
	if err == nil {
		plan.spec.capacity.consumeAll = true
	}
	return plan, err
}

func newSoloRefund(kind Kind, source sourceType, reservation func(string) (ReservationRef, error), meta Meta, id string, wallets, platforms AccountPair, payment Payment) (Plan, error) {
	total, err := paymentTotal(payment)
	if err != nil || !validPrimitive(total) || !positive(total) || meta.ActorUserID != 0 || !wallets.valid() || !platforms.valid() {
		return Plan{}, ErrInvalidPlan
	}
	p, err := newPlan(meta, kind, source, id, db.U128{})
	if err != nil {
		return Plan{}, err
	}
	ref, err := reservation(id)
	if err != nil {
		return Plan{}, err
	}
	p = p.add(platformRole(platforms.General), negate(payment.General)).add(userRole(wallets.General), payment.General).
		add(roleForAsset(platformRole(platforms.Game), Game), negate(payment.Game)).add(roleForAsset(userRole(wallets.Game), Game), payment.Game)
	return p.consume(ref), nil
}

func NewCatchReward(meta Meta, id string, wallet, external int64, reward Amount) (Plan, error) {
	return newSoloReward(KindCatchReward, sourceCatchSession, CatchSessionReservation, Game, meta, id, wallet, external, reward)
}

func NewBlueWhaleReward(meta Meta, id string, wallet, external int64, reward Amount) (Plan, error) {
	return NewBlueWhaleAward(meta, id, wallet, external, reward, false, false)
}

// NewBlueWhaleAward leaves capacity for further awards and cancellation at an intermediate checkpoint.
func NewBlueWhaleAward(meta Meta, id string, wallet, external int64, reward Amount, dive, intermediate bool) (Plan, error) {
	plan, err := newSoloReward(KindBlueWhaleReward, sourceBlueWhaleSession, BlueWhaleSessionReservation, General, meta, id, wallet, external, reward)
	if err == nil {
		plan.spec.capacity.consumeAll = !intermediate
		if dive {
			plan.spec.sourceSeq = db.U128{15: 1}
		}
	}
	return plan, err
}

func newSoloReward(kind Kind, source sourceType, reservation func(string) (ReservationRef, error), asset Asset, meta Meta, id string, wallet, external int64, reward Amount) (Plan, error) {
	if meta.ActorUserID != 0 || wallet <= 0 || external <= 0 || !validPrimitive(reward) || !positive(reward) {
		return Plan{}, ErrInvalidPlan
	}
	p, err := newPlan(meta, kind, source, id, db.U128{})
	if err != nil {
		return Plan{}, err
	}
	ref, err := reservation(id)
	if err != nil {
		return Plan{}, err
	}
	p = p.add(roleForAsset(externalRole(external), asset), negate(reward)).add(roleForAsset(userRole(wallet), asset), reward)
	return p.consume(ref), nil
}

// BlueWhaleBadgeMilli is the cumulative donation credit earned by one honor.
const BlueWhaleBadgeMilli int64 = 10_000

// NewBlueWhaleBadgeReward affects donation credit only. Neither wallet receives
// a posting. The game commits the permanent claim in the same transaction.
func NewBlueWhaleBadgeReward(meta Meta, generalAccount int64) (Plan, error) {
	if meta.ActorUserID <= 0 || generalAccount <= 0 {
		return Plan{}, ErrInvalidPlan
	}
	p, err := operationPlan(meta, KindBlueWhaleBadgeReward)
	if err != nil {
		return Plan{}, err
	}
	p.spec.donation = &donationChange{userID: meta.ActorUserID, accountID: generalAccount, delta: AmountFromMilli(BlueWhaleBadgeMilli)}
	return p, nil
}
