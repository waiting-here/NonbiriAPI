package donation

import (
	"encoding/json"
	"reflect"
	"strings"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

// Schema follows the exact request wire types, including nullable fields, so
// model tools cannot silently diverge from the existing API parsers.
func agentTypeSchema(t reflect.Type) map[string]any {
	if t.Kind() == reflect.Pointer {
		return map[string]any{"anyOf": []any{agentTypeSchema(t.Elem()), map[string]any{"type": "null"}}}
	}
	if t.Kind() == reflect.Struct && (strings.HasPrefix(t.Name(), "RequestField[") || strings.HasPrefix(t.Name(), "NullableField[")) {
		f, _ := t.FieldByName("Value")
		return agentTypeSchema(f.Type)
	}
	out := map[string]any{}
	switch t.Kind() {
	case reflect.String:
		out["type"] = "string"
		if t == reflect.TypeOf(contract.NativeService("")) {
			out["enum"] = contract.AllNativeServices()
		}
	case reflect.Bool:
		out["type"] = "boolean"
	case reflect.Int, reflect.Int64, reflect.Int32:
		out["type"] = "integer"
	case reflect.Float64:
		out["type"] = "number"
	case reflect.Slice, reflect.Array:
		out["type"] = "array"
		out["items"] = agentTypeSchema(t.Elem())
	case reflect.Map:
		out["type"] = "object"
		out["additionalProperties"] = agentTypeSchema(t.Elem())
	case reflect.Struct:
		props := map[string]any{}
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			name := strings.Split(f.Tag.Get("json"), ",")[0]
			if name == "-" {
				continue
			}
			if f.Anonymous {
				child := agentTypeSchema(f.Type)
				if fields, ok := child["properties"].(map[string]any); ok {
					for k, v := range fields {
						props[k] = v
					}
				}
				continue
			}
			if f.PkgPath != "" {
				continue
			}
			if name == "" {
				name = f.Name
			}
			v := agentTypeSchema(f.Type)
			if v["type"] == "string" && name != "upstream_model_id" && (strings.HasSuffix(name, "_id") || strings.Contains(name, "revision")) {
				v["pattern"] = "^[0-9]+$"
			}
			if t == reflect.TypeFor[agentReadInput]() {
				switch name {
				case "status":
					v["enum"] = agentReadStatuses
				case "decision":
					v["enum"] = agentReadDecisions
				case "source":
					v["enum"] = agentReadSources
				case "query":
					v["maxLength"] = 512
				case "donation_key_id":
					v["description"] = "目录记录中的 key_id。"
				}
			}
			props[name] = v
		}

		switch t.Name() {
		case "BindingTargetInput":
			out["required"] = []string{"donation_key_id", "upstream_model_id", "native_services"}
		case "tokenPricesWire":
			out["required"] = []string{"uncached_input", "cache_write_input", "cache_read_input", "output"}
		case "discountWire":
			out["required"] = []string{"enabled", "percent", "start_at", "end_at"}
		case "pricingWire":
			out["required"] = []string{"mode"}
			out["description"] = "per_request 填 user_price 和 donor_reward，积分最多三位小数。per_token 填 user_prices 和 donor_rewards，保留接口费率精度。"
		}
		out["type"] = "object"
		out["properties"] = props
		out["additionalProperties"] = false
	}
	return out
}
func agentSchema(value any, description string, required []string, keep ...string) json.RawMessage {
	out := agentTypeSchema(reflect.TypeOf(value))
	if description != "" {
		out["description"] = description
	}
	if required == nil {
		required = []string{}
	}
	out["required"] = required
	if len(keep) > 0 {
		allow := map[string]bool{}
		for _, k := range keep {
			allow[k] = true
		}
		props := out["properties"].(map[string]any)
		for key := range props {
			if !allow[key] {
				delete(props, key)
			}
		}
	}
	raw, _ := json.Marshal(out)
	return raw
}

func AgentOperationSchemas() map[string]json.RawMessage {
	return map[string]json.RawMessage{
		"donation.review":             agentSchema(agentReviewWire{}, "整份审核，expected_revision 取捐赠版本。approve 和 reject 必须带当前待审 signature，保留已批准部分和现有设置。force_reject 撤销整笔，须有单独权限并填写原因。", []string{"expected_revision", "decision", "reason"}),
		"donation.handle":             agentSchema(agentRefWire{}, "标记已处理。expected_revision 取 handling.revision。", []string{"expected_revision"}, "expected_revision"),
		"donation.key.update":         agentSchema(agentKeyWire{}, "仅改指定密钥的所填项，expected_revision 取捐赠版本。enabled 控制该密钥，不能代替捐赠者刷新授权。可空限额用 null 清除，仍受捐赠者授权限制。共享并发、RPM、超限行为（reject 或 queue）及排队上限（0 不限）同时影响自用与公益，修改时须带 expected_key_limits_revision。input_token_reserve 和 output_token_reserve 一起提交。", []string{"key_id", "expected_revision"}),
		"donation.key.failure_policy": agentSchema(agentRefWire{}, "设置连续失败阈值，0 表示关闭。expected_revision 取捐赠版本。", []string{"key_id", "expected_revision", "threshold"}, "key_id", "expected_revision", "threshold"),
		"donation.key.reset":          agentSchema(agentRefWire{}, "重置整把密钥的失败记录，expected_revision 取捐赠版本。", []string{"key_id", "expected_revision"}, "key_id", "expected_revision"),
		"donation.use.reset":          agentSchema(agentRefWire{}, "只重置一项已批准服务的失败记录，expected_revision 取该项服务的版本。", []string{"use_id", "expected_revision"}, "use_id", "expected_revision"),
	}
}
func AgentReadSchemas() map[string]json.RawMessage {
	return map[string]json.RawMessage{
		"donations":       agentSchema(agentReadInput{}, "", nil, "donation_id", "status", "owner_id"),
		"donation_models": agentSchema(agentReadInput{}, "", nil, "donation_id", "donation_key_id", "source", "query"),
		"review_history":  agentSchema(agentReadInput{}, "", nil, "donation_id", "decision"),
	}
}
