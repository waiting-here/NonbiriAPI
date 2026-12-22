// Package modeltype defines the public operations enabled for a logical model.
package modeltype

import (
	"database/sql/driver"
	"errors"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

type Set []contract.Operation

func Default() Set       { return Set{contract.OperationChatCompletions, contract.OperationResponses} }
func (s Set) Clone() Set { return append(Set{}, s...) }
func (s Set) Mask() (int64, error) {
	if len(s) == 0 || len(s) > len(contract.AllOperations()) {
		return 0, errors.New("invalid model types")
	}
	var mask int64
	seen := map[contract.Operation]bool{}
	for _, operation := range s {
		var bit int64
		for i, current := range contract.AllOperations() {
			if current == operation {
				bit = 1 << i
				break
			}
		}
		if bit == 0 {
			return 0, errors.New("invalid model type")
		}
		if seen[operation] {
			return 0, errors.New("duplicate model type")
		}
		mask |= bit
		seen[operation] = true
	}
	return mask, nil
}
func (s Set) Valid() bool { _, err := s.Mask(); return err == nil }
func (s Set) Supports(operation contract.Operation) bool {
	for _, current := range s {
		if current == operation {
			return true
		}
	}
	return false
}

// Matches reports supply for one requested operation or any operation if
// the caller is browsing without a type filter.
func (s Set) Matches(operation *contract.Operation) bool {
	if operation == nil {
		return len(s) > 0
	}
	return s.Supports(*operation)
}

func (s Set) Value() (driver.Value, error) { return s.Mask() }
func (s *Set) Scan(value any) error {
	mask, ok := value.(int64)
	if !ok || mask < 1 || mask >= 1<<len(contract.AllOperations()) {
		return errors.New("invalid stored model types")
	}
	*s = Set{}
	for i, operation := range contract.AllOperations() {
		if mask&(1<<i) != 0 {
			*s = append(*s, operation)
		}
	}
	return nil
}
