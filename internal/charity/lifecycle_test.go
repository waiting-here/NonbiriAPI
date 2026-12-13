package charity

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/usageinfo"
)

func TestConsumerUsageDetailsAggregateAndRetainUnknowns(t *testing.T) {
	e := newCharityTestEnv(t)
	first := e.accept(t, e.requestModel, 2400, 1)
	second := e.accept(t, e.requestModel, 2400, 1)
	tx := beginTestTx(t, e.store.DB())
	defer tx.Rollback()
	u := contract.Usage{Present: true, UncachedInputTokens: 2, OutputTokens: 1, SearchUnitsPresent: true, SearchUnitsMicros: 1250000, Modalities: contract.ModalityUsage{InputPresent: true, OutputPresent: true, Input: [3][4]int64{{1, 1, 0, 0}}, Output: [4]int64{1, 0, 0, 0}}}
	for _, id := range []string{first, second} {
		if _, err := tx.Exec(`UPDATE charity_reservations SET usage_uncached_input_tokens=2,usage_output_tokens=1,usage_details=? WHERE logical_request_id=?`, usageinfo.Encode(u), id); err != nil {
			t.Fatal(err)
		}
	}
	got, err := e.service.testConsumerExport(t.Context(), tx, e.callerID, charityTestNow+1)
	if err != nil || !got.UsageDetailsPresent || got.UsageDetails.SearchUnitsMicros != 2500000 || got.UsageDetails.Modalities.Input[0][1] != 2 {
		t.Fatalf("aggregate details: %+v %v", got, err)
	}
	if _, err := tx.Exec(`UPDATE charity_reservations SET usage_details='{}' WHERE logical_request_id=?`, second); err != nil {
		t.Fatal(err)
	}
	got, err = e.service.testConsumerExport(t.Context(), tx, e.callerID, charityTestNow+1)
	if err != nil || !got.UsageDetailsPresent || got.UsageDetails.SearchUnitsPresent || got.UsageDetails.Modalities.InputPresent || got.UncachedInput != "4" {
		t.Fatalf("legacy contribution: %+v %v", got, err)
	}
	for _, id := range []string{first, second} {
		if _, err := tx.Exec(`UPDATE charity_reservations SET usage_unknown=1,usage_details=? WHERE logical_request_id=?`, usageinfo.Encode(contract.Usage{SearchUnitsPresent: true, SearchUnitsMicros: 1}), id); err != nil {
			t.Fatal(err)
		}
	}
	got, err = e.service.testConsumerExport(t.Context(), tx, e.callerID, charityTestNow+1)
	if err != nil || got.UsageDetails.Present || !got.UsageDetails.SearchUnitsPresent || got.UsageDetails.SearchUnitsMicros != 2 {
		t.Fatalf("independent units: %+v %v", got, err)
	}
}

func TestExportConsumerTxAggregateCutoffAndCleanupRollback(t *testing.T) {
	environment := newCharityTestEnv(t)
	requestID := environment.accept(t, environment.requestModel, 2400, 1)
	terminalAt := charityTestNow + 30
	reward := u128Blob(t, 1250)

	tx := beginTestTx(t, environment.store.DB())
	if _, err := tx.Exec(`UPDATE charity_reservations SET state='committed',
original_charge_milli=2500,user_charge_milli=2000,donor_reward_total_mag=?,
usage_uncached_input_tokens=11,cache_write_input_tokens=12,cache_read_input_tokens=13,
usage_output_tokens=14,usage_unknown=1,finalized_at=?,updated_at=?
WHERE logical_request_id=?`, reward, terminalAt, terminalAt, requestID); err != nil {
		t.Fatal(err)
	}
	inside, err := environment.service.testConsumerExport(context.Background(), tx, environment.callerID, terminalAt+1)
	if err != nil {
		t.Fatal(err)
	}
	want := ConsumerExport{
		RequestCount: "1", OriginalCharge: "2.5", Charged: "2", Saved: "0.5", DonorReward: "1.25",
		UncachedInput: "11", CacheWriteInput: "12", CacheReadInput: "13", Output: "14", UsageUnknownCount: "1",
	}
	if inside != want {
		t.Fatalf("same-tx aggregate = %+v, want %+v", inside, want)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}

	tx = beginTestTx(t, environment.store.DB())
	afterRollback, err := environment.service.testConsumerExport(context.Background(), tx, environment.callerID, terminalAt+1)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if afterRollback != (ConsumerExport{
		RequestCount: "1", OriginalCharge: "0", Charged: "0", Saved: "0", DonorReward: "0",
		UncachedInput: "0", CacheWriteInput: "0", CacheReadInput: "0", Output: "0", UsageUnknownCount: "0",
	}) {
		t.Fatalf("rolled-back aggregate = %+v", afterRollback)
	}

	tx = beginTestTx(t, environment.store.DB())
	if _, err := tx.Exec(`UPDATE charity_reservations SET state='committed',
original_charge_milli=2500,user_charge_milli=2000,donor_reward_total_mag=?,
usage_uncached_input_tokens=11,cache_write_input_tokens=12,cache_read_input_tokens=13,
usage_output_tokens=14,usage_unknown=1,finalized_at=?,updated_at=?
WHERE logical_request_id=?`, reward, terminalAt, terminalAt, requestID); err != nil {
		t.Fatal(err)
	}
	commitTestTx(t, tx)

	decisionNow := terminalAt + terminalRetention
	tx = beginTestTx(t, environment.store.DB())
	cutoff, err := environment.service.testConsumerExport(context.Background(), tx, environment.callerID, decisionNow)
	if err != nil {
		t.Fatal(err)
	}
	if cutoff.RequestCount != "0" || cutoff.OriginalCharge != "0" || cutoff.DonorReward != "0" {
		t.Fatalf("ordinary cutoff aggregate = %+v", cutoff)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}

	tx = beginTestTx(t, environment.store.DB())
	cleaned, err := environment.service.CleanupTx(context.Background(), tx, decisionNow, 10)
	if err != nil || cleaned != 1 {
		t.Fatalf("CleanupTx = %d, %v", cleaned, err)
	}
	var insideCount int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM charity_reservations WHERE logical_request_id=?`, requestID).Scan(&insideCount); err != nil || insideCount != 0 {
		t.Fatalf("inside cleanup count = %d, %v", insideCount, err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	var outsideCount int
	if err := environment.store.DB().QueryRow(`SELECT COUNT(*) FROM charity_reservations WHERE logical_request_id=?`, requestID).Scan(&outsideCount); err != nil || outsideCount != 1 {
		t.Fatalf("rolled-back cleanup count = %d, %v", outsideCount, err)
	}
}

func TestTerminalReservationCleanupUsesTimeRange(t *testing.T) {
	environment := newCharityTestEnv(t)
	for _, test := range []struct{ name, query, index string }{
		{"requests", cleanupRequestReservationsSQL, "idx_charity_reservations_retention"},
		{"usage", cleanupUsageReservationsSQL, "idx_donation_usage_retention"},
	} {
		t.Run(test.name, func(t *testing.T) {
			rows, err := environment.store.DB().Query("EXPLAIN QUERY PLAN "+test.query, charityTestNow-terminalRetention, 100)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			var steps []string
			for rows.Next() {
				var id, parent, unused int
				var detail string
				if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
					t.Fatal(err)
				}
				steps = append(steps, detail)
			}
			if err := rows.Err(); err != nil {
				t.Fatal(err)
			}
			plan := strings.Join(steps, " | ")
			if !strings.Contains(plan, test.index+" (finalized_at<?)") || strings.Contains(plan, "TEMP B-TREE") {
				t.Fatalf("cleanup must use a bounded ordered time range: %s", plan)
			}
		})
	}
}

func TestCleanupOnlyWaitsForWriterWhenDue(t *testing.T) {
	e := newCharityTestEnv(t)
	id := e.accept(t, e.requestModel, 2400, 1)
	if _, err := e.store.DB().Exec("UPDATE charity_reservations SET state='released',finalized_at=?,updated_at=? WHERE logical_request_id=?", charityTestNow, charityTestNow, id); err != nil {
		t.Fatal(err)
	}
	due := charityTestNow + terminalRetention
	writer := beginTestTx(t, e.store.DB())
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if n, err := e.service.Cleanup(ctx, due-1, 100); err != nil || n != 0 {
		t.Fatal("empty batch blocked on writer", n, err)
	}
	blocked, stop := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer stop()
	if n, err := e.service.Cleanup(blocked, due, 100); !errors.Is(err, context.DeadlineExceeded) || n != 0 {
		t.Fatal("unexpected cleanup during writer contention", n, err)
	}
	if err := writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	if n, err := e.service.Cleanup(t.Context(), due, 100); err != nil || n != 1 {
		t.Fatal("unable to resume", n, err)
	}
}

func (s *Service) testConsumerExport(ctx context.Context, tx *sql.Tx, userID, now int64) (ConsumerExport, error) {
	finish, err := s.PrepareConsumerTx(ctx, tx, userID, now)
	if err != nil {
		return ConsumerExport{}, err
	}
	return finish(ctx, tx)
}
