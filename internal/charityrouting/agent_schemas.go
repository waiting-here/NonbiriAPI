package charityrouting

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
			switch name {
			case "channel_id":
				v["description"] = "使用预设查询返回的完整 mch_ 渠道编号。"
			case "upstream_model_id":
				v["description"] = "捐赠目录中的完整型号 model。"
			case "expected_binding_revision":
				v["description"] = "对应模型的 bindings.binding_revision，初始值可为 0。"
			case "binding_id":
				v["description"] = "绑定组的 id，勿用目标或密钥编号。"
			case "query":
				if t == reflect.TypeFor[agentPresetReadInput]() {
					v["maxLength"] = 128
				} else {
					v["description"] = "公益模型完整名称中的连续片段，至多 256 字节。"
				}
			}
			if v["type"] == "string" && name != "channel_id" && name != "upstream_model_id" && (strings.HasSuffix(name, "_id") || strings.Contains(name, "revision")) {
				v["pattern"] = "^[0-9]+$"
			}
			props[name] = v
		}

		switch t.Name() {
		case "BindingTargetInput":
			out["required"] = []string{"donation_key_id", "upstream_model_id", "native_services"}
		case "PresetBindingRevision":
			out["required"] = []string{"charity_model_id", "expected_binding_revision"}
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
		"charity.model.create":         agentSchema(modelCreateWire{}, "按接口约定创建公益模型。协管须有创建权限，设置 affinity_ttl_seconds 另需亲和权限。省略传输方式、模型类型和角色策略时沿用接口默认值。", []string{"provider", "model", "enabled", "pricing", "discount", "flatten_tool_calls"}),
		"charity.model.update":         agentSchema(modelPatchWire{}, "expected_revision 取 model.revision。仅提交要改的字段，计价、设置、角色策略和亲和时间各需相应权限。token_reserve_credits 传 null 可清除。", []string{"expected_revision"}),
		"charity.model.delete":         agentSchema(ModelDelete{}, "删除整个公益模型，expected_revision 取 model.revision，confirmation 须有明确的非空确认。", []string{"expected_revision", "confirmation"}),
		"charity.binding.add":          agentSchema(agentBindingInput{}, "新增一组绑定。每个目标都要列出已批准服务的非空子集，至少一项服务须能服务于该模型。可含不同上游型号，不会联网测试。", []string{"expected_binding_revision", "targets"}, "expected_binding_revision", "targets"),
		"charity.binding.update":       agentSchema(agentBindingInput{}, "整体替换指定组的所有目标。列全要保留的目标和服务，每个目标的服务须是已批准服务的非空子集。", []string{"expected_binding_revision", "binding_id", "targets"}),
		"charity.binding.delete":       agentSchema(agentBindingInput{}, "只移除 binding_id 指定的一组并整理顺序。保留其他组，不删除捐赠、密钥或模型。", []string{"expected_binding_revision", "binding_id"}, "expected_binding_revision", "binding_id"),
		"charity.binding.apply_preset": agentSchema(ApplyBindingPreset{}, "从 charity_binding_presets 取捐赠、渠道、预设和各映射模型的当前版本。只复用映射，不改变来源和授权，不联网。missing_model 表示捐赠目录缺少上游型号，already_bound 表示已有绑定，两者会跳过。其他错误整批回滚。", []string{"channel_id", "expected_channel_revision", "expected_preset_revision", "expected_donation_revision", "models"}),
	}
}
func AgentReadSchemas() map[string]json.RawMessage {
	return map[string]json.RawMessage{
		"charity_models":          agentSchema(agentReadInput{}, "", nil),
		"charity_binding_presets": agentSchema(agentPresetReadInput{}, "", []string{"donation_id"}),
	}
}
