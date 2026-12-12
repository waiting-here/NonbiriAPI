package inactivity

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"net/http"
	"net/url"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

// Execution totals are independent of the audience selection. The execution
// log has no reliable link to an account after de-identification.
type cleanupCount struct {
	Decay      int `json:"decay"`
	NoCharge   int `json:"no_charge"`
	Protection int `json:"protection"`
}

type cleanupSummary struct {
	cleanupCount
	People       *int           `json:"people"`
	GeneralMilli string         `json:"general_milli"`
	GameMilli    string         `json:"game_milli"`
	ProtectedNow int            `json:"protected_now"`
	Trend        []cleanupCount `json:"trend"`
}

type activityStatistics struct {
	useractivity.Report
	Cleanup *cleanupSummary `json:"cleanup"`
}

func (s *Service) statistics(ctx context.Context, q useractivity.Query) (activityStatistics, error) {
	var out activityStatistics
	tx, _, err := s.beginAdmin(ctx, false)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	out.Report, err = useractivity.ReportTx(ctx, tx, s.now().Unix(), q)
	if err != nil {
		return out, err
	}
	if out.Offset != nil {
		out.Cleanup, err = readCleanup(ctx, tx, &out.Report)
		if err != nil {
			return out, err
		}
	}
	return out, tx.Commit()
}

func readCleanup(ctx context.Context, tx *sql.Tx, r *useractivity.Report) (*cleanupSummary, error) {
	result := &cleanupSummary{Trend: make([]cleanupCount, len(r.Trend))}
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE ban_kind='protective_inactivity'`).Scan(&result.ProtectedNow); err != nil {
		return nil, err
	}
	// The schema guarantees retain_until = created_at + auditLife. Use the
	// existing ordered retention index, without a second index on every run.
	rows, err := tx.QueryContext(ctx, `SELECT created_at,action,user_id,general_milli,game_milli
 FROM inactivity_runs WHERE retain_until>=? AND retain_until<? ORDER BY retain_until,id`, r.Period.Start+auditLife, r.Period.End+auditLife)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var general, game, term big.Int
	people := map[int64]struct{}{}
	complete := true
	i := 0
	for rows.Next() {
		var at int64
		var user sql.NullInt64
		var action, g, h string
		if err = rows.Scan(&at, &action, &user, &g, &h); err != nil {
			return nil, err
		}
		if user.Valid {
			people[user.Int64] = struct{}{}
		} else {
			complete = false
		}
		for at >= r.Trend[i].End {
			i++
		}
		bucket := &result.Trend[i]
		if action == "protection" {
			result.Protection++
			bucket.Protection++
			continue
		}
		result.Decay++
		bucket.Decay++
		if g == "0" && h == "0" {
			result.NoCharge++
			bucket.NoCharge++
			continue
		}
		if _, ok := term.SetString(g, 10); !ok {
			return nil, errors.New("inactivity: invalid general debit")
		}
		general.Add(&general, &term)
		if _, ok := term.SetString(h, 10); !ok {
			return nil, errors.New("inactivity: invalid game debit")
		}
		game.Add(&game, &term)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if complete {
		n := len(people)
		result.People = &n
	}
	result.GeneralMilli = general.String()
	result.GameMilli = game.String()
	return result, nil
}

func parseStatistics(r *http.Request) (useractivity.Query, error) {
	var q useractivity.Query
	if len(r.URL.RawQuery) > 8192 || noBody(r) != nil {
		return q, ErrInvalid
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return q, ErrInvalid
	}
	for key, values := range params {
		if key != "any" && len(values) != 1 {
			return q, ErrInvalid
		}
		switch key {
		case "from":
			q.From = values[0]
		case "through":
			q.Through = values[0]
		case "grain":
			q.Grain = values[0]
		case "any":
			for _, value := range values {
				q.Any = append(q.Any, strings.Split(value, ","))
			}
		case "without":
			q.Without = strings.Split(values[0], ",")
		default:
			return q, ErrInvalid
		}
	}
	return q, nil
}

func (s *Service) statisticsHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	q, err := parseStatistics(r)
	var report activityStatistics
	if err == nil {
		report, err = s.statistics(r.Context(), q)
	}
	switch {
	case err == nil:
		httperr.WriteJSON(w, http.StatusOK, report)
	case errors.Is(err, ErrForbidden):
		reply(w, nil, err)
	case errors.Is(err, ErrInvalid), errors.Is(err, useractivity.ErrInvalid):
		httperr.WriteError(w, httperr.New(httperr.CodeInvalidRequest, "Check the dates, interval and activity filters."))
	default:
		httperr.WriteError(w, httperr.New(httperr.CodeServiceUnavailable, "Activity statistics are temporarily unavailable."))
	}
}
