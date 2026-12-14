package resources

import (
	"context"
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/queryread"
)

type modelNameDraft struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

func (n modelNameDraft) fullName() string { return n.Provider + "/" + n.Model }

func (n modelNameDraft) stem(digits int) string {
	model := []rune(n.Model)
	return string(model[:min(len(model), maxModelNameRunes-1-digits)])
}

type modelNameMatch struct {
	ID              string       `json:"id"`
	FullName        string       `json:"full_name"`
	BindingRevision string       `json:"binding_revision"`
	Browse          *ModelBrowse `json:"browse"`
}

type modelNameSuggestion struct {
	Invalid        bool            `json:"invalid,omitempty"`
	SuggestedModel string          `json:"suggested_model,omitempty"`
	Existing       *modelNameMatch `json:"existing,omitempty"`
}

// This is only a preview. CreateModel still decides uniqueness, and appending a
// binding still requires an explicit model ID and the observed binding revision.
func (api *httpAPI) checkModelNames(w http.ResponseWriter, req *http.Request, principal UserPrincipal) {
	if !requireEmptyQuery(w, req) {
		return
	}
	var body struct {
		Names []modelNameDraft `json:"names"`
	}
	if _, ok := decodeStrictObject(w, req, &body); !ok {
		return
	}
	if len(body.Names) == 0 || len(body.Names) > maxBindingBatch {
		writeResourceError(w, ErrInvalidRequest)
		return
	}
	result, err := userPageRead(req.Context(), api.repository, principal.UserID, pagination.Default(), func(ctx context.Context, tx *sql.Tx) ([]modelNameSuggestion, error) {
		return suggestModelNames(ctx, tx, principal.UserID, body.Names)
	})
	if err != nil {
		writeResourceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Data []modelNameSuggestion `json:"data"`
	}{result})
}

func suggestModelNames(ctx context.Context, tx *sql.Tx, userID int64, names []modelNameDraft) ([]modelNameSuggestion, error) {
	result := make([]modelNameSuggestion, len(names))
	args := []any{userID}
	used := make(map[string]bool, len(names))
	for i, n := range names {
		if !validModelIdentity(n.Provider, n.Model) {
			result[i].Invalid = true
			continue
		}
		if !used[n.fullName()] {
			args = append(args, n.fullName())
			// Reserve even names that occur later, e.g. chat-2 after chat.
			used[n.fullName()] = true
		}
	}
	if len(args) == 1 {
		return result, nil
	}
	models, err := queryread.Collect(ctx, tx, `SELECT id,full_name,binding_revision FROM models
WHERE user_id=? AND full_name IN (`+strings.TrimSuffix(strings.Repeat("?,", len(args)-1), ",")+")", args, func(s pageScanner) (Model, error) {
		var model Model
		err := s.Scan(&model.ID, &model.FullName, &model.BindingRevision)
		return model, err
	})
	if err != nil {
		return nil, err
	}
	if err = attachModelBrowseTx(ctx, tx, userID, models); err != nil {
		return nil, err
	}
	matches := make(map[string]*modelNameMatch, len(models))
	for _, m := range models {
		matches[m.FullName] = &modelNameMatch{ID: m.ID, FullName: m.FullName, BindingRevision: m.BindingRevision, Browse: m.Browse}
	}

	// Only collisions need a second index lookup. Long names have a different
	// prefix at each digit boundary because each component is at most 64 runes.
	stems := map[string]bool{}
	seen := map[string]bool{}
	for i, n := range names {
		if result[i].Invalid {
			continue
		}
		full := n.fullName()
		result[i].Existing = matches[full]
		if matches[full] == nil && !seen[full] {
			seen[full] = true
			result[i].SuggestedModel = n.Model
			continue
		}
		for digits := 1; digits <= len(strconv.Itoa(maxPersonalModels+maxBindingBatch+1)); digits++ {
			stems[n.Provider+"/"+n.stem(digits)] = true
		}
	}
	if len(stems) == 0 {
		return result, nil
	}

	args = args[:0]
	for stem := range stems {
		args = append(args, stem)
	}
	// A binary range for stem + "-" avoids LIKE's case folding and wildcard
	// interpretation. CROSS JOIN keeps the small set of prefixes outermost.
	rows, err := tx.QueryContext(ctx, `WITH wanted(stem) AS (VALUES `+strings.TrimSuffix(strings.Repeat("(?),", len(args)), ",")+`)
SELECT DISTINCT m.full_name FROM wanted w CROSS JOIN models m
WHERE m.user_id=? AND m.full_name>=w.stem||'-' AND m.full_name<w.stem||'.'`, append(args, userID)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var full string
		if err := rows.Scan(&full); err != nil {
			return nil, err
		}
		used[full] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	next := map[modelNameDraft]int{}
	for i, n := range names {
		if result[i].Invalid || result[i].SuggestedModel != "" {
			continue
		}
		for suffix := max(2, next[n]); ; suffix++ {
			number := strconv.Itoa(suffix)
			suggestion := n.stem(len(number)) + "-" + number
			full := n.Provider + "/" + suggestion
			if !used[full] {
				used[full] = true
				next[n] = suffix + 1
				result[i].SuggestedModel = suggestion
				break
			}
		}
	}
	return result, nil
}
