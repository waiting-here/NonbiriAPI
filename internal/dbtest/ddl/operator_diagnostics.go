package ddl

import "strings"

// Published driver DDL stays immutable for earlier upgrade steps. Fresh
// databases create the current table directly without a rename/rebuild cycle.
var CurrentAgentDriversSQL = strings.Replace(AgentDriversSQL,
	"provider IN ('chat_completions','responses','chatgpt')",
	"provider IN ('chat_completions','responses','chatgpt','codex')", 1)
