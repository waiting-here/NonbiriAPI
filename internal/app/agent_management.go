package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"

	"github.com/waiting-here/NonbiriAPI/docs"
	"github.com/waiting-here/NonbiriAPI/internal/agentplan"
	"github.com/waiting-here/NonbiriAPI/internal/aiagent"
	"github.com/waiting-here/NonbiriAPI/internal/auth"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

func managementRequestSchema(download, private bool) json.RawMessage {
	properties := map[string]any{
		"route":        map[string]string{"type": "string", "description": "照抄目录中的 METHOD /path/{id}，保留占位符。"},
		"path_params":  map[string]any{"type": "object", "description": "按占位符原名传值，如 id 和 keyId。", "additionalProperties": map[string]string{"type": "string"}},
		"query":        map[string]any{"type": "object", "additionalProperties": map[string]string{"type": "string"}},
		"body":         map[string]string{"description": "按接口约定填写 JSON，无正文时省略。"},
		"body_base64":  map[string]string{"type": "string", "description": "仅二进制上传时使用，与 body 互斥。"},
		"content_type": map[string]string{"type": "string", "description": "仅使用 body_base64 时必填。"},
	}
	if download {
		properties["download"] = map[string]string{"type": "boolean", "description": "交付文件时仅对目录中 download=true 的 GET 传 true，生成对话内下载入口。"}
	}
	if private {
		properties["approval_input"] = map[string]any{"type": "string", "enum": []string{"api_key", "search_api_key", "picture_book_secret", "protected_values", "connection_file", "level_file"}, "description": "仅需本人补充密钥或文件时填目录给出的值。密钥字段留空缺，绘本 secret 仅填 mode=replace，导入文件省略整个 body。请求适配用 protected_values，给 replace 项显式列出 sensitive_paths，选中的字符串留作空串。不要索取聊天明文。"}
	}
	raw, _ := json.Marshal(map[string]any{"type": "object", "properties": properties, "required": []string{"route"}, "additionalProperties": false})
	return raw
}

func (o *agentOperations) managementTools(automatic, admin bool) []aiagent.Tool {
	if o.runtime == nil {
		return nil
	}
	out := []aiagent.Tool{
		{Name: "management_catalog", Parameters: json.RawMessage(`{"type":"object","properties":{"search":{"type":"string","description":"业务关键词或路径。查文档时按原文片段匹配。"},"route":{"type":"string"},"document":{"type":"string","description":"使用 documents 中的文件名，主契约为 api-contract.md。"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100,"description":"每次最多返回的路由条数或文档行数，路由至多 40 条。"}},"additionalProperties":false}`)},
		{Name: "management_read", Parameters: managementRequestSchema(!automatic, false)},
		{Name: "refresh_models", Parameters: managementRequestSchema(false, false)},
	}
	if !automatic {
		out = append(out, aiagent.Tool{Name: "propose_management_operation", ChatOnly: true, Parameters: managementRequestSchema(false, admin)})
	}
	return out
}

func decodeManagement(raw json.RawMessage, value any) error {
	if len(raw) > 12<<20 {
		return aiagent.ErrInvalid
	}
	d := json.NewDecoder(strings.NewReader(string(raw)))
	d.DisallowUnknownFields()
	if err := d.Decode(value); err != nil {
		return aiagent.ErrInvalid
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return aiagent.ErrInvalid
	}
	return nil
}

func (o *agentOperations) readManagement(ctx context.Context, actor agentplan.Actor, name string, raw json.RawMessage) (json.RawMessage, error) {
	if o.runtime == nil {
		return nil, aiagent.ErrUnavailable
	}
	if name == "management_catalog" {
		return o.managementCatalog(ctx, actor, raw)
	}
	var input struct {
		auth.ManagementRequest
		Download bool `json:"download,omitempty"`
	}
	if err := decodeManagement(raw, &input); err != nil {
		return nil, err
	}
	if input.Download {
		if actor.Automatic || name != "management_read" {
			return nil, aiagent.ErrForbidden
		}
		path, err := o.runtime.ManagementDownloadPath(ctx, sessionAgentActor(actor), input.ManagementRequest)
		if err != nil {
			return nil, err
		}
		return json.Marshal(map[string]string{"status": "ready_to_download", "download_path": path, "message": "已生成对话内下载入口。由本人点击后按当时权限导出，尚未下载文件。"})
	}
	effect := auth.ManagementRead
	if name == "refresh_models" {
		effect = auth.ManagementDiscovery
	}
	var key [24]byte
	if _, err := rand.Read(key[:]); err != nil {
		return nil, err
	}
	return o.runtime.ExecuteManagement(ctx, sessionAgentActor(actor), actor.Automatic, input.ManagementRequest, effect, "agent-"+hex.EncodeToString(key[:]))
}

func (o *agentOperations) managementCatalog(ctx context.Context, actor agentplan.Actor, raw json.RawMessage) (json.RawMessage, error) {
	var input struct {
		Search   string `json:"search"`
		Route    string `json:"route"`
		Document string `json:"document"`
		Offset   int    `json:"offset"`
		Limit    *int   `json:"limit"`
	}
	if err := decodeManagement(raw, &input); err != nil || input.Offset < 0 || len(input.Search) > 256 || input.Limit != nil && (*input.Limit < 1 || *input.Limit > 100) {
		return nil, aiagent.ErrInvalid
	}
	limit := 100
	if input.Limit != nil {
		limit = *input.Limit
	}
	routes, err := o.runtime.ManagementCatalog(ctx, sessionAgentActor(actor), actor.Automatic)
	if err != nil {
		return nil, err
	}
	if input.Document != "" {
		if strings.ContainsAny(input.Document, "/\\") || !strings.HasSuffix(input.Document, ".md") {
			return nil, aiagent.ErrInvalid
		}
		b, err := docs.Files.ReadFile(input.Document)
		if err != nil {
			return nil, aiagent.ErrNotFound
		}
		lines := strings.Split(string(b), "\n")
		if input.Offset > len(lines) {
			return nil, aiagent.ErrInvalid
		}
		start := input.Offset
		if input.Search != "" {
			for start < len(lines) && !strings.Contains(strings.ToLower(lines[start]), strings.ToLower(input.Search)) {
				start++
			}
		}
		end := start
		size := 0
		for end < len(lines) && end-start < limit && size+len(lines[end]) < 14000 {
			size += len(lines[end]) + 1
			end++
		}
		return json.Marshal(map[string]any{"document": input.Document, "offset": start, "next_offset": end, "total_lines": len(lines), "text": strings.Join(lines[start:end], "\n")})
	}
	matched := []managementEntry{}
	for _, route := range routes {
		entry := catalogEntry(route, actor.Automatic)
		if input.Route != "" && input.Route != route.Route || !entry.matches(input.Search) {
			continue
		}
		matched = append(matched, entry)
	}
	start := min(input.Offset, len(matched))
	end := start + min(40, limit, len(matched)-start)
	files, _ := docs.Files.ReadDir(".")
	names := make([]string, 0, len(files))
	for _, file := range files {
		names = append(names, file.Name())
	}
	instructions := "用 document 和 search 读接口契约，按需查现值。认证、提权和请求标识由系统处理。202 仅表示受理。查大范围请求日志请传 page 和 page_size，若返回 search_id，再查 log-searches/{search_id}。"
	if actor.Role == "admin" && !actor.Automatic {
		instructions += "用户双重验证由专用工具处理。用 users 的 kind=mfa 查询，用 propose_operations 的 users.mfa_reset 提请重置。"
	}
	return json.Marshal(map[string]any{"routes": matched[start:end], "total": len(matched), "next_offset": end, "documents": names, "instructions": instructions})
}

func (o *agentOperations) PreviewManagement(ctx context.Context, actor agentplan.Actor, op agentplan.Operation) (agentplan.Preview, error) {
	if actor.Automatic || o.runtime == nil || op.Kind != "management.api" {
		return agentplan.Preview{}, aiagent.ErrForbidden
	}
	var proposal managementProposal
	if err := decodeManagement(op.Input, &proposal); err != nil {
		return agentplan.Preview{}, err
	}
	input, err := proposal.request(actor, "")
	if err != nil {
		return agentplan.Preview{}, err
	}
	if _, err := o.runtime.ResolveManagement(ctx, sessionAgentActor(actor), false, input, auth.ManagementWrite); err != nil {
		return agentplan.Preview{}, err
	}
	proposal.ManagementRequest = input
	raw, _ := json.MarshalIndent(proposal, "", "  ")
	method, path, _ := strings.Cut(input.Route, " ")
	meta, _ := managementlog.DescribeRoute(method, path)
	title := meta.Summary
	if title == "" {
		title = "管理操作 · " + input.Route
	}
	return agentplan.Preview{Title: title, Description: "批准后按当前权限执行此请求。资源版本、操作范围和业务规则由原管理接口再次校验。", After: string(raw), ApprovalInput: proposal.ApprovalInput, ApprovalFields: proposal.approvalFields, ApprovalDestination: proposal.destination(), Dangerous: true, RequiresElevation: managementNeedsElevation(input.Route)}, nil
}

func managementNeedsElevation(route string) bool {
	// The domain remains the final authority. These known sensitive operations
	// request the browser's existing one-use elevation flow before execution.
	return strings.Contains(route, "/legal-hold") || strings.Contains(route, "/mfa/reset") || route == "DELETE /admin/api/users/{id}"
}

func (o *agentOperations) ExecuteManagement(ctx context.Context, actor agentplan.Actor, op agentplan.Operation, requestKey, approvalValue string) (json.RawMessage, error) {
	if actor.Automatic || o.runtime == nil || op.Kind != "management.api" {
		return nil, aiagent.ErrForbidden
	}
	var proposal managementProposal
	if err := decodeManagement(op.Input, &proposal); err != nil {
		return nil, err
	}
	if (proposal.ApprovalInput == "") != (approvalValue == "") {
		return nil, aiagent.ErrInvalid
	}
	input, err := proposal.request(actor, approvalValue)
	if err != nil {
		return nil, err
	}
	return o.runtime.ExecuteManagement(ctx, sessionAgentActor(actor), false, input, auth.ManagementWrite, requestKey)
}
