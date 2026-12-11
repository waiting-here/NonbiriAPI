// Package presets contains the current defaults shared by the service and the offline upgrader.
package presets

import "embed"

//go:embed auto-review.json chat.json tool-descriptions.json auto-review-memory.md chat-memory.md
var Files embed.FS
