package db

// A posted reward reached a live donor. Account deletion removes the link
// through ON DELETE SET NULL, without turning the payment into a skipped one.
// The receiver must exist when recording the payment, so guard that transition
// separately from the facts that remain true for the lifetime of the row.
const DispatchRewardSchema = `
CREATE TRIGGER dispatch_posted_reward_insert BEFORE INSERT ON dispatch_claims
WHEN NEW.donor_reward_state='posted'
 AND (NEW.receiver_user_id IS NULL OR NEW.donor_reward_actual_milli IS NULL)
BEGIN SELECT RAISE(ABORT,'posted reward requires a receiver and an amount'); END;
CREATE TRIGGER dispatch_posted_reward_update
BEFORE UPDATE OF donor_reward_state,donor_reward_actual_milli,receiver_user_id ON dispatch_claims
WHEN (OLD.donor_reward_state<>'posted' AND NEW.donor_reward_state='posted'
      AND (OLD.donor_reward_state<>'pending' OR NEW.receiver_user_id IS NULL
           OR NEW.receiver_user_id IS NOT OLD.receiver_user_id OR NEW.donor_reward_actual_milli IS NULL))
 OR (OLD.donor_reward_state='posted' AND (
      NEW.donor_reward_state<>'posted' OR NEW.donor_reward_actual_milli IS NOT OLD.donor_reward_actual_milli
      OR (NEW.receiver_user_id IS NOT OLD.receiver_user_id
          AND (NEW.receiver_user_id IS NOT NULL OR EXISTS(SELECT 1 FROM users WHERE id=OLD.receiver_user_id)))))
BEGIN SELECT RAISE(ABORT,'invalid posted reward transition'); END;
`
