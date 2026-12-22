# Gateway model controls

`ai-sdk-gateway-v3` and `ai-sdk-gateway-v4` select their respective native wire protocols explicitly. Both support text, image generation, embeddings and rerank; see the [paths, headers and service boundaries](api-contract.md#24-native-ai-sdk-gateway-v3v4-compatibility). Setting up an AI SDK Gateway channel requires only the endpoint URL, API key and protocol version. Models can be bound immediately with zero dedicated capability declarations; `/admin/api/gateway-model-capabilities` and the `gateway_model_capabilities` tables are retired, while historical management records remain readable.

## Discovery and untyped catalog entries

`GET /config` retains `language`, `embedding`, `image` and `reranking` entries matching the configured specification version (`v3` or `v4`). Entries that omit `modelType` or set `modelType` to `null` or `""` are also retained with empty `NativeServices` (`evidence_source = "unknown"`), allowing operators with binding permissions to select the intended service at bind time. Explicit non-inference types (such as `video` or `speech`) are skipped.

## Output budgets and structured outputs

Both `max_completion_tokens` and `max_tokens` compile to `maxOutputTokens`, preserving the exact integer in `1..2147483647` (for example, `128000` remains `128000`). `null` is treated as absent; when both fields are present, their non-null values must match. No local model cap or fallback budget is injected.

Both `v3` and `v4` translate `response_format`:

| Chat `response_format` | Native Gateway `responseFormat` | `strict` handling |
| --- | --- | --- |
| `null` or `{"type":"text"}` | Omitted (default text) | Not applicable |
| `{"type":"json_object"}` | `{"type":"json"}` | Not applicable |
| `{"type":"json_schema","json_schema":{...}}` | `{"type":"json","name":...,"schema":...,"description"?:...}` | On `openai/*`, boolean `strict` maps to `providerOptions.openai.strictJsonSchema`. On other targets, omitted/`null`/`false` compiles directly; explicit `strict:true` rejects at `model preflight`. |

Zero-argument function tools may omit `parameters` (compiled as `{"type":"object","properties":{}}`); malformed non-object schemas reject. Neutral options `stream:null`, `reasoning_effort:null`, `logprobs:false|null`, `logit_bias:{}|null`, `n:1|null`, `assistant.refusal:null`, `tool_calls:null|[]`, `tool_choice:"auto"` without tools, and matching `role="tool"` `name` fields are accepted.

## Reasoning, storage and prompt caching by target prefix

`ai-sdk-gateway-v4` sends standard fields (`maxOutputTokens`, top-level `reasoning` across `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `responseFormat` and function tools) directly without guessing a provider namespace.

Controls that require vendor-specific `providerOptions` are determined strictly from the bound `target.UpstreamModel()` prefix:

| Upstream model ID prefix | `cache_control` | `store` | `v3` `reasoning_effort` |
| --- | --- | --- | --- |
| `anthropic/<model>`, `bedrock/[region.]anthropic.<model>` | Enabled (`anthropic_explicit` lowering onto the final eligible block) | Rejected at `model preflight` | On-demand: `"none"` sends `thinking:{"type":"disabled"}`; non-`"none"` checks the normalized model (`claude-opus-4-5*` sends `effort` only; 4.5-and-earlier legacy models reject with `400`; 4.6+ and future models send `thinking:{"type":"adaptive"}` + `effort`). Omitting `reasoning_effort` never injects `thinking`. |
| `openai/<model>` | Rejected at `model preflight` | Maps boolean to `providerOptions.openai.store` (including `/v1/responses` `store:false`) | Maps to `providerOptions.openai.reasoningEffort` with `forceReasoning:true` and `systemMessageMode:"system"`. |
| Other prefixes (`google/*`, `deepseek/*`) or unprefixed custom IDs | Rejected at `model preflight` | Rejected at `model preflight` | Rejected at `model preflight` (`v4` top-level `reasoning` remains supported). |

### How to read the sampling rules

These rules describe what the target can represent. With the model's [optional sampling setting](request-admission.md#optional-sampling-parameters) off, unsupported fields still rule out that target. With it on, the router first looks for a complete path. Only after that search fails can local conversion omit eligible caller fields. The setting never drops an explicit cache marker, changes a reasoning mode, resolves mutually exclusive choices or retries a provider rejection with a modified body.

When configuring an automatic cache default, open the [target preview](api-contract.md#cache-compatibility-preview) in request adaptation. A shared model can have several targets in a single binding. For example, the same default can rule out a Gemini target and still work on an Anthropic target. Review inherited defaults and any forced values before switching to a local setting. Saving a rule does not test the provider.

### Anthropic sampling and cache rules

On `anthropic/*` and `bedrock/[region.]anthropic.*` targets:

- `presence_penalty`, `frequency_penalty` and `seed` reject before dispatch.
- When `adaptive` thinking is not active (caller omitted `reasoning_effort`, passed `"none"`, used `v4`, or targeted `claude-opus-4-5*`), `temperature` (`0..1`, mutually exclusive with `top_p`) and forced `tool_choice` remain available. Models that should default to thinking can set native `providerOptions.anthropic.thinking` through request adaptation.
- When `v3` `adaptive` thinking is active, `temperature`, `top_p` and `top_k` reject, and `claude-opus-5-5*`, `claude-sonnet-5-5*`, `claude-fable-5-1*` and `claude-mythos-5-1*` reject forced `tool_choice` (`"required"` or named function).
- Root `cache_control` (and automatic `providerOptions.anthropic.cacheControl` defaults from request adaptation) lowers onto the final eligible block, including a tool result. Explicit markers on system/user/assistant text blocks, function tools, and the final block of a tool-result text array keep their positions and `5m`/`1h` TTLs. At most four effective breakpoints are allowed, and all `1h` breakpoints must precede `5m` breakpoints in effective provider order. Caller markers take precedence over adaptation defaults.

### OpenAI sampling rules

On `openai/*` targets in `v3`, `top_k` rejects; when a non-`"none"` `reasoning_effort` activates `forceReasoning`, `temperature`, `top_p`, `presence_penalty` and `frequency_penalty` also reject, while `"none"` permits `temperature` and `top_p` to coexist. OpenAI `store` controls upstream storage behavior as documented by the provider and does not guarantee intermediary zero retention.

## Attribution, streaming, continuation and diagnostics

- **Cost attribution**: Site setting `gateway_user_attribution_enabled` defaults to `false`. When enabled, the server sends a user-and-origin-scoped pseudonym in `providerOptions.gateway.user`.
- **Adaptation protection**: Role policies, field exclusions and body replacements run before target validation. Native extensions cannot overwrite active translated budgets, reasoning, storage, `responseFormat`, cache controls, or compiled `prompt`/`tools`.
- **Continuation and truncation**: Replies with reasoning, `providerMetadata` signatures, or text after a tool call (`Text A -> tool-call -> Text B`) emit ordered parts in `extra_content.gateway.content`; `extra_content.nonbiri.continuation_id` is attached only when opaque `providerMetadata` is present, avoiding unnecessary candidate lock-in on unsigned tool turns. Google `signature` / `thoughtSignature` / `thought_signature` aliases and documented function-call placeholders (`skip_thought_signature_validator`, `context_engineering_is_the_way_to_go`) are supported under the same rules as Gemini Chat. When generation stops with `finishReason.unified == "length"` during a tool call, the connector emits `finish_reason:"length"`, retains valid `usage`, and never fabricates `"{}"` for truncated arguments.
- **Streaming and warnings**: Accepted Chat streams send 20-second idle SSE comments, honor `transport_rule`, accept documented `v3`/`v4` provider warnings as advisory, and record bounded private diagnostics on malformed or incomplete streams.

## Upgrading an existing channel

The offline converter's `--check` result lists approved changes in `gateway_changes`, using the declaration's position in ascending ID order. Review the removal of the local token ceiling and any always-on reasoning settings before applying the upgrade. The converter rejects incompatible declarations during both check and apply and keeps the source intact. Inspect the indicated rows on a stopped recovery copy. The report omits endpoint addresses and model names.
