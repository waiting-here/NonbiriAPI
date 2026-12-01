package ddl

import (
	"fmt"
	"strings"
)

var schema51ConfigurationPermissions = []string{"charity.request_adaptation", "charity.affinity", "charity.price_templates.manage", "risk.configure"}

// StewardCharityPermissionsSQL extends the retained capture projections without
// changing the historical management schema used by older upgrade sources.
var StewardCharityPermissionsSQL = permissionCaptureSQL(schema51ConfigurationPermissions)

func permissionCaptureSQL(keys []string) string {
	var result strings.Builder
	for _, body := range strings.Split(ManagementDetailsSQL, "\nCREATE TRIGGER ")[1:] {
		if !strings.HasPrefix(body, "management_capture_steward_permissions_") {
			continue
		}
		name := strings.Fields(body)[0]
		for _, side := range []string{"OLD", "NEW"} {
			marker := ",'limits.users.endpoint_limit_max',CASE WHEN json_type(" + side + ".limits,"
			var fields strings.Builder
			for _, key := range keys {
				fmt.Fprintf(&fields, ",'permissions.%s',CASE WHEN json_type(%s.permissions,'$.\"%s\"') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(%s.permissions,'$.\"%s\"') AS TEXT),1,512) ELSE NULL END", key, side, key, side, key)
			}
			body = strings.ReplaceAll(body, marker, fields.String()+marker)
		}
		fmt.Fprintf(&result, "DROP TRIGGER %s;\nCREATE TRIGGER %s\n", name, body)
	}
	return result.String()
}
