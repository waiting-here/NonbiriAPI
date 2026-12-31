package claim

import (
	"context"
	"errors"
	"testing"
)

func connectionClaimInput(t *testing.T) (*claimFixture, ClaimInput) {
	t.Helper()
	f := newClaimFixture(t)
	owner := f.seedUser("connection-owner", false)
	key := f.seedKey(owner, "connection-key")
	request := f.acceptSelf(owner, 1)
	return f, ClaimInput{RequestID: request.ID, ActorUserID: owner, PersonalModelID: key.modelID, AttemptSeq: 1, Purpose: PurposeSelf, Candidate: key.candidate}
}

func TestConnectionClaimRejectsStaleOrForeignAuthorityBeforeWrites(t *testing.T) {
	f, valid := connectionClaimInput(t)
	foreign := f.seedUser("connection-other", false)
	for name, mutate := range map[string]func(*ClaimInput){
		"foreign caller":     func(in *ClaimInput) { in.ActorUserID = foreign },
		"credential version": func(in *ClaimInput) { in.Candidate.Authorization.CredentialVersion++ },
		"grant revision":     func(in *ClaimInput) { in.Candidate.Authorization.GrantRevision++ },
		"target revision":    func(in *ClaimInput) { in.Candidate.Authorization.TargetRevision++ },
		"missing target": func(in *ClaimInput) {
			in.Candidate.Authorization.TargetID = 0
			in.Candidate.Authorization.TargetRevision = 0
		},
	} {
		t.Run(name, func(t *testing.T) {
			input := valid
			mutate(&input)
			if _, err := f.service.Claim(context.Background(), input); !errors.Is(err, ErrNotFound) {
				t.Fatalf("claim accepted stale/foreign authority: %v", err)
			}
		})
	}
	var claims, targets int
	if err := f.db.QueryRow(`SELECT (SELECT count(*) FROM dispatch_claims),(SELECT count(*) FROM dispatch_claim_targets)`).Scan(&claims, &targets); err != nil || claims != 0 || targets != 0 || f.codec.openCount() != 0 {
		t.Fatalf("rejected authority wrote/decrypted: claims=%d targets=%d opens=%d err=%v", claims, targets, f.codec.openCount(), err)
	}
}

func TestConnectionClaimRechecksTargetAtDispatchAndReleasesOnlyItsReference(t *testing.T) {
	f, input := connectionClaimInput(t)
	ctx := context.Background()
	handle, err := f.service.Claim(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE model_binding_targets SET revision=revision+1 WHERE id=?`, input.Candidate.Authorization.TargetID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.TakeForDispatch(ctx, handle); !errors.Is(err, ErrNotFound) || f.codec.openCount() != 0 {
		t.Fatalf("revoked target dispatched: opens=%d err=%v", f.codec.openCount(), err)
	}
	for range 2 {
		if _, err := f.service.ReleaseUndispatched(ctx, handle); err != nil {
			t.Fatal(err)
		}
	}
	var targets, secrets, attempts int
	if err := f.db.QueryRow(`SELECT (SELECT count(*) FROM dispatch_claim_targets),(SELECT count(*) FROM endpoint_key_secrets),(SELECT count(*) FROM request_attempts)`).Scan(&targets, &secrets, &attempts); err != nil || targets != 0 || secrets != 1 || attempts != 0 {
		t.Fatalf("release references: targets=%d secrets=%d attempts=%d err=%v", targets, secrets, attempts, err)
	}
}

func TestConnectionClaimCompletionKeepsSafeFactsAfterAuthorizationIsRemoved(t *testing.T) {
	f, input := connectionClaimInput(t)
	ctx := context.Background()
	handle, err := f.service.Claim(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	dispatch, err := f.service.TakeForDispatch(ctx, handle)
	if err != nil {
		t.Fatal(err)
	}
	dispatch.Clear()
	if _, err := f.db.Exec(`UPDATE endpoint_keys SET enabled=0 WHERE id=?`, input.Candidate.EndpointKeyID); err != nil {
		t.Fatal(err)
	}
	outcome := AttemptOutcome{Kind: ResultResponse, UpstreamStatus: 200, ProtocolSuccess: true}
	for range 2 {
		if _, err := f.service.CompleteAttempt(ctx, handle, outcome); err != nil {
			t.Fatal(err)
		}
	}
	var state, configured, wire string
	var targetRefs, secretRefs, facts int
	var credentialID, version, grantRevision, targetRevision int64
	if err := f.db.QueryRow(`SELECT c.state,c.secret_ref_id IS NOT NULL,
(SELECT count(*) FROM dispatch_claim_targets WHERE claim_id=c.id),
(SELECT count(*) FROM request_attempt_service_facts WHERE claim_id=c.id),
f.credential_id_snapshot,f.credential_version,f.grant_revision,f.target_revision,f.configured_type,f.wire_type
FROM dispatch_claims c JOIN request_attempt_service_facts f ON f.claim_id=c.id WHERE c.id=?`, handle.ClaimID()).Scan(&state, &secretRefs, &targetRefs, &facts, &credentialID, &version, &grantRevision, &targetRevision, &configured, &wire); err != nil {
		t.Fatal(err)
	}
	a := input.Candidate.Authorization
	if state != "committed" || secretRefs != 0 || targetRefs != 0 || facts != 1 || credentialID != a.CredentialID || version != a.CredentialVersion || grantRevision != a.GrantRevision || targetRevision != a.TargetRevision || configured != string(a.ConfiguredType) || wire != string(input.Candidate.ConnectorType) {
		t.Fatalf("terminal facts lost or live reference retained: state=%s refs=%d/%d facts=%d versions=%d/%d/%d/%d types=%s/%s", state, secretRefs, targetRefs, facts, credentialID, version, grantRevision, targetRevision, configured, wire)
	}
}

func TestLastClaimReleaseRetiresDeletedCredential(t *testing.T) {
	f, input := connectionClaimInput(t)
	ctx := t.Context()
	handle, err := f.service.Claim(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	var versionID, secretID int64
	if err := f.db.QueryRow(`SELECT t.credential_version_id,c.secret_ref_id FROM dispatch_claims c
 JOIN dispatch_claim_targets t ON t.claim_id=c.id WHERE c.id=?`, handle.ClaimID()).Scan(&versionID, &secretID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE credentials SET current_version_id=NULL,connection_id=NULL,enabled=0,
 deleted_at=?,updated_at=?,revision=revision+1 WHERE id=?`, f.clock.Load(), f.clock.Load(), input.Candidate.Authorization.CredentialID); err != nil {
		t.Fatal(err)
	}
	// Without a current credential the active claim is still a live reference.
	if pending, err := hasOrphanSecretWork(ctx, f.store.ReadDB(), f.clock.Load()); err != nil || pending {
		t.Fatalf("active claim reported as orphan work: pending=%t err=%v", pending, err)
	}
	for range 2 {
		if _, err := f.service.ReleaseUndispatched(ctx, handle); err != nil {
			t.Fatal(err)
		}
	}
	var retired, orphaned bool
	if err := f.db.QueryRow(`SELECT v.secret_ref_id IS NULL AND v.retired_at IS NOT NULL,
 s.orphaned_at IS NOT NULL FROM credential_versions v JOIN endpoint_key_secrets s ON s.id=? WHERE v.id=?`, secretID, versionID).
		Scan(&retired, &orphaned); err != nil || !retired || !orphaned {
		t.Fatalf("release left the last reference live: retired=%t orphaned=%t err=%v", retired, orphaned, err)
	}
	if pending, err := hasOrphanSecretWork(ctx, f.store.ReadDB(), f.clock.Load()); err != nil || !pending {
		t.Fatalf("released claim not detected at cutoff: pending=%t err=%v", pending, err)
	}
}

// Dispatch reuses only the authority read inside its own transaction.
func TestConnectionDispatchRechecksCurrentForceStorePolicy(t *testing.T) {
	f, input := connectionClaimInput(t)
	handle, err := f.service.Claim(t.Context(), input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.db.Exec("UPDATE endpoint_keys SET force_store_false=1-force_store_false WHERE id=?", input.Candidate.EndpointKeyID); err != nil {
		t.Fatal(err)
	}
	if dispatch, err := f.service.TakeForDispatch(t.Context(), handle); !errors.Is(err, ErrNotFound) || dispatch != nil || f.codec.openCount() != 0 {
		t.Fatalf("changed store policy dispatched: opens=%d err=%v", f.codec.openCount(), err)
	}
	var state string
	if err = f.db.QueryRow("SELECT state FROM dispatch_claims WHERE id=?", handle.ClaimID()).Scan(&state); err != nil || state != "claimed" {
		t.Fatalf("rejected dispatch state=%s err=%v", state, err)
	}
	if _, err = f.db.Exec("UPDATE endpoint_keys SET force_store_false=1-force_store_false WHERE id=?", input.Candidate.EndpointKeyID); err != nil {
		t.Fatal(err)
	}
	dispatch, err := f.service.TakeForDispatch(t.Context(), handle)
	if err != nil {
		t.Fatal(err)
	}
	dispatch.Clear()
}
