package db

import (
	"database/sql/driver"
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/endpointtags"
	"github.com/waiting-here/NonbiriAPI/internal/sqliteadapter"
)

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("nbi_endpoint_domains", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		value, ok := args[0].(string)
		if !ok {
			return "[]", nil
		}
		encoded, err := json.Marshal(endpointtags.Domains(value))
		return string(encoded), err
	})
}
