# Chat and Decisions connectors

The connector selected for an endpoint determines its available upstream protocols. A call also needs an enabled platform `model_types` entry and an upstream service authorized by the endpoint, credential and binding. Keys remain bound to their endpoint and encrypted context; the platform does not infer a protocol from a hostname or model name.

| Client operation | Authorized native service and connector | Upstream resource appended to the versioned base |
| --- | --- | --- |
| `/v1/chat/completions` | OpenAI family `chat_completions` first; otherwise bounded conversion through selected `responses`, Anthropic `anthropic_messages`, Gemini `gemini_generate_content` or Gateway `gateway_text` | `/chat/completions`, `/responses`, `/messages`, `/models/{model}:generateContent` (or `:streamGenerateContent?alt=sse`), or `/language-model` |
| `/v1/responses` | OpenAI family `responses` first; otherwise bounded conversion through selected `chat_completions` or Gateway `gateway_text` | `/responses`, `/chat/completions`, or `/language-model` |
| `/v1/responses/compact`, `/v1/responses/input_tokens` | Corresponding OpenAI family service explicitly authorized | `/responses/compact`, `/responses/input_tokens`; no Chat conversion |
| Embeddings, image generation, Decisions and other direct operations | Corresponding OpenAI family service explicitly authorized; Gateway also supports embeddings, image generation and rerank | Matching native suffix; Gateway uses its service-specific suffix |

The OpenAI family consists of `openai-compatible`, `openai-chat-completions`, `openai-responses` and `openai-decisions`. Their explicit `native_services` selections can authorize the same supported direct services, including Decisions. Omitting the selection keeps the legacy subset for that type; it does not enable all services. Native routes take precedence over compatible conversions. For example, an `openai-responses` endpoint with `embeddings` authorized at every layer can call `/embeddings`; an `openai-chat-completions` binding with `responses` selected uses native `/responses` before considering conversion. The upstream model must actually support the service. Gemini and Anthropic remain Chat conversion connectors. Native Responses remains stateless. See [direct inference](direct-inference.md) for the complete 13-type registry and legacy defaults.

These connectors use the shared outbound boundary, cancellation, timeouts, concurrency limits and credential protections. Responses are bounded to 8 MiB for JSON or 32 MiB cumulatively for SSE, with 256 KiB lines and 1 MiB events, or a smaller configured shared limit. Translated output also respects those bounds. Upstream IDs and model metadata are projected to local completion IDs and the requested platform model; explicit continuation fields below retain the opaque information needed by that protocol.

## Chat extension compatibility

Native OpenAI-compatible and dedicated Chat routes preserve message and tool-call
`extra_content` unchanged, including unknown vendor extensions and JSON/SSE
responses. The platform does not require a vendor-field whitelist for these
passthrough routes; the upstream determines whether it accepts the extension.
Translated routes retain fields that have a lossless mapping and report fields
they cannot represent instead of silently removing them.

On native Chat routes, a response `content` array made entirely of text and
readable Mistral-style thinking blocks is projected into two strings. The
outer text blocks form `content`. Text nested inside `thinking` forms
`reasoning_content`. The same mapping applies to each streaming delta.
For example, a thinking-only delta has an empty answer. A subsequent delta
can carry both the last piece of reasoning and the first piece of the answer.
Clients can append each field separately through the end of the stream.

The same native Chat route recognizes the following message and delta shapes on
any configured endpoint. The model ID and hostname do not select a parser.

| Returned shape | Chat projection |
| --- | --- |
| `reasoning_content` string | Keep the supplied reasoning. This is used by DeepSeek, Kimi and Qwen. |
| `reasoning` string | Also expose its text in `reasoning_content`. Groq parsed mode, vLLM and Ollama's OpenAI-compatible endpoint use this shape. |
| `reasoning_details[]` | Read `text` from `reasoning.text` and `summary` from `reasoning.summary` in array order. Keep each complete detail, including IDs, indexes, signatures and encrypted entries. |
| `thinking_blocks[]` | Read `thinking` from typed `thinking` entries. Keep the native blocks, including signatures and `redacted_thinking` data, for clients that replay history. |
| Unsigned `content[]` thinking blocks | Accept both nested text parts and a string-valued `thinking` field. Ordinary text parts form the answer. |

An existing nonempty `reasoning_content` takes precedence. A structured detail
or thinking block supplies the readable projection in preference to its scalar
mirror. A signature or encrypted block alone supplies no display text. Text in
ordinary `content`, including literal `<think>` tags, remains answer text.
Keep the original fields required by the upstream when constructing native
Chat history. Provider references include [Groq parsed output](https://console.groq.com/docs/reasoning),
[OpenRouter reasoning details](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens),
[LiteLLM thinking blocks](https://github.com/BerriAI/litellm/blob/main/litellm/llms/anthropic/chat/handler.py)
and [Qwen reasoning summaries and encrypted history](https://www.alibabacloud.com/help/en/model-studio/cot-summary).

Some Chat streams repeat their finished choice in the final usage frame.
For a matching choice and finish reason with an empty delta, the platform
delivers the accounting snapshot separately. Identical final accounting and
metadata can be omitted after they have already been sent. Changed usage
details or additional response metadata are retained.
[OpenRouter streaming reference](https://github.com/OpenRouterTeam/docs/blob/main/api_reference/streaming.mdx)

Native Chat keeps a content array intact when it carries an image, reference,
non-null signature, unfamiliar part data or conflicting reasoning. Clients that
keep provider-specific history can send structured assistant messages back to
the native Chat service. For example, for an unsigned Mistral turn with thinking
followed by an answer, place the returned thinking text in
`{"type":"thinking","thinking":[{"type":"text","text":"…"}]}`, then append the
answer as `{"type":"text","text":"…"}` in the assistant's `content` array.
[Mistral describes streaming and multi-turn history in its reasoning guide.](https://docs.mistral.ai/inference/conversations/reasoning)

## Gemini Chat

Google's OpenAI-compatible Chat API and SillyTavern presets carry thought signatures through `tool_calls[].signature`, `tool_calls[].extra_content.google.thoughtSignature`, `tool_calls[].extra_content.google.thought_signature`, and assistant-level `thoughtSignature` or `extra_content.google.thoughtSignature` / `thought_signature`. Equal values within the same scope are deduplicated; conflicting values return `400` naming the offending field path. The native Gemini connector translates signatures into GenerateContent, and Gateway v3/v4 map them to `providerOptions.google.thoughtSignature`.

Client-constructed or imported function-call histories may use Google's documented bypass placeholders (`"skip_thought_signature_validator"` and `"context_engineering_is_the_way_to_go"`) on function-call blocks only; real upstream responses still require non-placeholder signatures. When an `assistant` turn contains both exemplar text and `tool_calls` and repeats the same placeholder on the outer message and `tool_calls` (as in SillyTavern SPreset workflows), the exemplar text stays unsigned and only the corresponding `functionCall` block carries the placeholder. For Gemini 4 Hydrogen, repeat the same placeholder on parallel examples or supply it on the first call alone. Only the first function call carries the placeholder upstream, and the matching results share the following user turn. Real signatures remain attached to their original blocks. Native `google.parts` containing text, thought text and client function calls also map while preserving order, signatures and arguments, and must match the visible Chat projection. See [Google's compatibility documentation](https://ai.google.dev/gemini-api/docs/openai).

The Meowssiah 2.1.7 preset sends `"tool_choice":"required"` on a SillyTavern Custom connection when forcing a reply tool. SillyTavern 1.19.0 omits the separate native `toolConfig` on that path, so any declared function can satisfy the request. To require one particular function, send `"tool_choice":{"type":"function","function":{"name":"soliumbra_reply"}}` and declare that function in `tools`. Gemini accepts system and developer instructions before the conversation. Post-processing that converts later instructions into user text preserves their order but changes their role and priority.

Gemini rejects tool-call flattening during candidate preflight because the text tool format cannot retain Google thought signatures. Both JSON and SSE calls require this option to be disabled.

Configure the complete API mount, for example `https://generativelanguage.googleapis.com/v1beta`. The connector authenticates with `x-goog-api-key`. An explicit operator-configured [Cloudflare route](cloudflare-egress.md) can move this credential into a private outbound query parameter when required by the gateway. Direct requests retain header authentication. Model IDs are one path segment, optionally prefixed once with `models/`.

Supported Chat input includes leading system/developer text, user/assistant text, function definitions and matched tool results, temperature, top-p, stop sequences, one candidate, output-token limits, and streaming. Images must be bounded PNG, JPEG, GIF or WebP base64 data URLs. Arbitrary remote image URLs, audio, files, server-executed tools, `store`, multiple candidates, strict function schemas and `parallel_tool_calls:false` with tools are incompatible. `response_format` supports `text` and `json_object`; JSON-schema formats are incompatible.

The resolved upstream model determines which `reasoning_effort` values the connector can translate.

| Upstream model | Chat input | GenerateContent setting |
| --- | --- | --- |
| Gemini 3.8 Flash | `low`, `medium`, `high` | The matching `thinkingLevel` |
| Gemini 4 Carbon and Argon | `minimal` or `low`, `medium`, `high` | `LOW`, `MEDIUM` or `HIGH` |
| Gemini 4 Neon and Hydrogen | The same levels plus `xhigh` | The same values plus `XHIGH` |
| Known Gemini 2.5 Pro, Flash and Flash-Lite targets | `minimal`/`low`, `medium`, `high` | A `thinkingBudget` of 1,024, 8,192 or 24,576 respectively. Flash and Flash-Lite also accept `none` for a zero budget. |

Other recognized Gemini targets use their own supported levels. An unknown target with an explicit caller effort rejects during preflight. A configured native thinking budget or level conflicts with a caller-supplied effort. The independent `includeThoughts` flag can accompany either. These rules use Google's [OpenAI compatibility mapping](https://aistudio.google.com/docs/openai#thinking) and [model-specific thinking capabilities](https://aistudio.google.com/docs/thinking#thinking-levels).

The connector forwards a signed 32-bit `seed`. It also translates `top_k`, `frequency_penalty` and `presence_penalty` on targets that support them. An excluded optional field is removed before these checks. A nonexcluded unsupported field identifies the option in the rejection.

Function arguments must be JSON objects; omitted upstream `args` means `{}`. Tool-call IDs are preserved or generated from a fresh random response identity and call index when absent upstream, including multiple responses within one second. Every `role="tool"` result must match an unconsumed earlier `tool_call_id`, accepts string or `[{"type":"text",...}]` content, and may omit `name` or repeat the paired function name (conflicting `name`, duplicate receipts, unknown call IDs, or non-empty `name` on `user`/`assistant` messages return `400` with the exact field path). JSON-object results remain objects; ordinary text results use `{ "result": "..." }` in `functionResponse`. `tool_choice` preserves `"none"`, `"auto"` (accepted and omitted when `tools` is absent), `"required"` (`mode:"ANY"`), and `{"type":"function","function":{"name":"..."}}` (`mode:"ANY"` with `allowedFunctionNames`). Note that SillyTavern 2.1.7 custom OpenAI connections send `"tool_choice":"required"` when forcing tool use without naming a function; send `{"type":"function","function":{"name":"..."}}` when a single function must be locked. Unrewritten mid-conversation `system` or `developer` messages reject on Gemini with `messages[i].role`; rewriting them to `user` via client post-processing or model `role_policy` makes the turn admissible as user-weight text rather than top-level `systemInstruction`.

Replies with thoughts, signatures, or ordinary text after a tool call (`Text A -> functionCall -> Text B`) retain ordered native parts in `message.extra_content.google.parts`. When no thought or signature is present, `extra_content.google.parts` preserves block order without attaching `extra_content.nonbiri.continuation_id`. Streaming sends this complete extension once in its final delta. Clients must return it unchanged with the displayed assistant content, reasoning and tool calls; the compiler checks that these projections agree before replaying the native order. In the native Gemini connector, signatures are bounded to 64 KiB each (base64 or documented function-call placeholder on request history); the native part array has at most 4,096 entries within the request/response limits. Legacy message/tool `extra_content.google.thought_signature` remains accepted, and signed tool calls also retain that field. The platform never fabricates signatures or injects a validation-bypass value on its own. Protocol compatibility does not override the source-binding rules below.

Thought text is returned as `reasoning_content`. Native extensions are limited to `generationConfig.thinkingConfig` (`includeThoughts`, `thinkingBudget` or `thinkingLevel`) and `safetySettings`. Declare these paths in the existing request-adaptation configuration. Output budgets must use Chat token-limit fields; native changes to contents, tool configuration, platform identity or output limits are rejected. The platform pseudonym is sent as a lowercase `labels.safety_identifier` value.

A successful stream requires a recognized candidate finish reason. `STOP` maps to `stop` or `tool_calls`, `MAX_TOKENS` to `length`, and supported safety/policy blocks (including `SAFETY` and `ESCALATION`) to `content_filter`; candidates that omit empty `parts` on valid terminal states such as `MAX_TOKENS` or `SAFETY` remain valid and retain reported `usage`. Missing/unknown finish reasons, malformed function calls, content after termination and truncated streams fail. Usage-only tail frames are allowed; EOF alone does not complete a request.

`CONTINUATION` or a non-null `continuationToken` explicitly fails with an automatic-continuation-not-supported diagnostic and retains valid reported usage. The connector makes no follow-up request and does not label the partial output complete. Automatic long-output continuation, `partialArgs` and other tool-argument streaming APIs are outside this connector's scope.

Usage maps `promptTokenCount - cachedContentTokenCount` to uncached input, cached tokens to cache-read, and `candidatesTokenCount + thoughtsTokenCount` to output. Cache-write is zero. Cumulative snapshots replace earlier counts. Invalid, regressive or overflowing counts make usage unknown; inconsistent totals retain a diagnostic flag. Server-tool prompt consumption is not mapped into ordinary Chat buckets. Caller usage chunks follow `stream_options.include_usage`.

Discovery uses bounded `GET /models` pagination: at most 20 pages, 1 MiB in total and 1,000 original entries. Only models listing `generateContent` in `supportedGenerationMethods` are retained. Missing, null or empty lists provide no such evidence. Page cycles, malformed lists or entries and credential reflection fail the refresh and preserve the prior successful catalog. A protocol failure does not establish that the key is invalid.

## Multimodal usage and prices

Provider pricing can distinguish input modalities. Platform token billing has
four buckets: uncached input, cache-write input, cache-read input and output.
Separate text, image, audio or video prices are not available. Gemini modality
breakdowns and OpenAI audio-token details are not split into new billing buckets;
valid aggregate usage is settled at the configured bucket prices. Image responses
may retain supported text/image usage details in the public response while
settlement uses aggregate buckets. Per-request prices remain fixed. These totals
do not reproduce a provider's modality-specific invoice.

## Responses Chat

Configure the complete API mount, for example `https://api.openai.com/v1`. Authentication uses Bearer credentials. Every request sends `store:false` and requests `reasoning.encrypted_content`. Caller `store:true`, previous-response IDs, conversation references, background execution, remote file IDs and built-in tools are incompatible.

Chat messages map to Responses input messages and function-call/output items (including `[{"type":"text",...}]` ↔ `[{"type":"input_text",...}]` tool outputs and assistant `refusal` blocks). Supported controls include function tools (including zero-argument functions omitting `parameters`), tool choice, parallel tools, temperature, top-p, `verbosity` (`text.verbosity`), reasoning effort (`none` through `max`), `prompt_cache_key`, cache retention and text/JSON/JSON-schema response formats. Responses-to-Chat conversion omits redundant `n:1`. Omitted function `strict` remains false instead of acquiring the Responses default. Chat output-token limits map to `max_output_tokens`. Stop sequences, penalties, non-empty logit bias and multiple candidates are incompatible. User images may use HTTPS or data URLs with `auto`, `low`, `high` or `original` detail; the platform does not fetch them. `url_citation` annotations round-trip between Chat `message.annotations` and Responses `output_text.annotations` with rune-accurate offsets across multi-part UTF-8 text. Native extensions support only `reasoning.summary` and `text.verbosity`. When an upstream Responses reply ends `incomplete` due to `max_output_tokens` during a `function_call`, conversion emits `finish_reason:"length"`, retains valid `usage`, and preserves raw partial arguments without fabricating `"{}"`.

Responses reasoning items are returned in `message.extra_content.openai.reasoning` with their IDs, summary, typed `content`, optional signature, encrypted content and status. Each signature or ciphertext is bounded to 64 KiB. The complete extension, including its source binding, is bounded to 1 MiB and 128 items. Keep it for the next stateless reasoning or tool call. The connector replays the original items before the corresponding assistant text and calls. Each item's nonempty summary supplies its visible `reasoning_content`. An item with no readable summary uses its `content[].text` of type `reasoning_text`. SSE forwards summary deltas as they arrive and releases raw reasoning at item completion when the item has no readable summary. The displayed reasoning must match the retained items on replay. [Responses reasoning item schema](https://github.com/openai/openai-python/blob/main/src/openai/types/responses/response_reasoning_item.py)

Streaming validates response identity, increasing sequence numbers, item/content indexes and completed part lifecycles. A complete `response.output_item.done` can supply an entire item. An omitted index is resolved by ID or unambiguous arrival order. Some streams first supply the full `output` at `response.completed` or `response.incomplete`. That snapshot delivers the answer, refusal, reasoning and indexed tool calls exactly once. A sparse terminal can supply its status through the event type and its output through previously completed items. A nonempty terminal output must agree with the collected items. Incomplete responses require a supported reason to produce `length` or `content_filter`. Unsupported items or annotations, malformed tools, contradictory snapshots and unfinished items fail validation.

Both the summary and raw reasoning can use indexed text events directly or include explicit part wrappers. An omitted wrapper does not delay a readable summary delta. The completed item must agree with all observed text. [Ollama streaming implementation](https://github.com/ollama/ollama/blob/main/openai/responses.go)

A single self-contained terminal event can carry the response identity and full
output. An optional trailing SSE `[DONE]` marker is accepted after the semantic
terminal. EOF or a marker alone cannot complete the request.

Usage uses `input_tokens - cached_tokens - cache_write_tokens`, separate cache buckets and `output_tokens`. Reasoning tokens are already included in output and are not added again. Invalid bucket details or overflow make usage unknown. A contradictory total is a diagnostic flag, not a substitute for valid buckets.

Failed JSON responses and SSE error/failed events retain independently valid usage while remaining failures. Missing usage is never inferred from visible text or reasoning.

## Anthropic mid-conversation system messages, thinking and continuation

Model `role_policy` runs first. Leading consecutive `system` messages (and unrewritten leading `developer` messages) enter the top-level `system` array. Mid-conversation `system` messages (and unrewritten mid-conversation `developer` messages) appearing after `user`/`assistant` turns are never hoisted into top-level `system`. At target compilation, `target.UpstreamModel()` is normalized (lowercased, `anthropic/` and Bedrock/Vertex prefixes or `@`/` :` suffixes stripped, `.` normalized to `-`) and checked against two rules:

1. **Legacy model blacklist**: `claude-2*`, `claude-instant*`, `claude-3*`, `claude-sonnet-4*`, `claude-haiku-4*`, `claude-opus-4` through `4.7`, initial `claude-sonnet-5` (`5` / `5.0`) and initial `claude-haiku-5` (`5` / `5.0`) reject mid-conversation `system` before dispatch with `400` on `messages[i].role`.
2. **Turn-position check**: Mid-conversation `system` must follow a completed `user` turn (including `tool_result` turns), cannot immediately follow an ordinary `assistant` turn or split pending tool results, merges consecutive mid-conversation `system` entries into one `{"role":"system",...}` turn, and may only be followed by end-of-messages or an `assistant` turn. Invalid positions return `400` on `messages[i].role`.

All other models (including Opus 4.8+, Opus 5/5.5+, Sonnet 5.5+, Haiku 5.5+, Fable 5*, Mythos*, future Claude 6+ releases, and non-blacklisted custom names) send `{"role":"system",...}` in place. Upstream `400 invalid_request_error` responses rejecting `"system"` on `messages.*.role` are recognized as `CallerFault` so charity keys backed by custom model aliases do not accrue consecutive failures.

Thinking remains an explicit native request-adaptation choice. JSON `thinking`/`redacted_thinking` blocks, SSE `thinking_delta`/`signature_delta`, and official `tool_use.caller:{"type":"direct"}` markers are supported, along with zero-argument tools omitting `parameters`, `strict:false`, `n:1`, `response_format:{"type":"text"}`, `assistant.refusal:null`, `tool_calls:null|[]`, and matching `role="tool"` `name`. Actual readable thinking appears separately as `reasoning_content`; omitted and redacted text creates no fabricated explanation. Ordered blocks are retained in `message.extra_content.anthropic.content` whenever thinking/signatures are present or ordinary text follows a `tool_use` (`Text A -> tool_use -> Text B`); unsigned tool-interleaved replies omit `extra_content.nonbiri.continuation_id` so follow-up calls are not locked to one physical key. When `stop_reason` is `max_tokens` (or `model_context_window_exceeded`) during `tool_use`, JSON, SSE, and `force_stream` responses return `finish_reason:"length"`, retain reported `usage`, and never fabricate `"{}"` for empty or partial tool JSON. Signatures are opaque strings bounded to 64 KiB, redacted data to 1 MiB, and the content array to 4,096 blocks within the complete-body limits.

Clients must return complete thinking blocks on a thinking/tool round trip. Readable reasoning alone cannot restore a missing signature. Ordinary non-tool history can omit thinking under the upstream's rules. Known model/mode incompatibilities, invalid manual budgets and incompatible forced tool choices reject before dispatch; a manual budget is not applied as a universal constraint to adaptive models. `diagnostics:null`, supported usage speed metadata and null/empty citations are accepted; nonempty citations remain unsupported. Optional empty-choices usage frames are emitted only for `stream_options.include_usage:true`, while internal usage is always retained.

## Continuation source and history integrity

Generated opaque histories include `extra_content.nonbiri.continuation_id`, a bounded opaque source binding with no physical model, endpoint or credential identifiers. Retain it along with the provider namespace. The binding includes the caller and exact credential version; rotating to a different version does not silently reuse it. Routing confines these histories to the permitted physical source and rejects tool flattening or history changes that invalidate the continuation. A compatible protocol alone does not guarantee that another model or account can reuse a signature. Older untagged third-party histories remain accepted within their protocol; callers are responsible for retaining a compatible source. Direct connector integrations without a binding policy cannot enforce platform route affinity.

Gateway Chat and bounded Responses histories use `extra_content.gateway.content`; see the [Gateway continuation contract](api-contract.md#24-native-ai-sdk-gateway-v3v4-compatibility) for its closed metadata mapping. Continuation data is carried by the caller and does not create a platform session store.

Forced JSON-to-SSE conversion preserves each complete `anthropic`, `google`,
`gateway` or `nonbiri` snapshot as a single field; it never splits the native
part array into replacement snapshots. A snapshot that cannot fit one 256 KiB
SSE line, including its envelope and any smaller configured limit, fails
explicitly. OpenAI reasoning arrays can be split at complete-item boundaries
and aggregate without repeating items or concatenating the source token.
The full response still has its existing JSON/SSE total limits.

Forced Chat transport keeps typed reasoning details in source order. Compatible
text increments can extend the current detail. A completed signature or an opaque
block retains its boundary. A standalone `encrypted_content` snapshot is sent
whole between reasoning and the answer. Tool-to-text streaming releases pending
reasoning metadata once the upstream stream has completed successfully.
When a large response mirrors the same readable text in several fields,
fragments carry those mirrors together so clients that select a fallback
field see each fragment once. Conflicting ciphertext snapshots or ambiguous
block boundaries that exceed a line budget produce a conversion error.

Chat audio conversion decodes each independently encoded `audio.data` fragment,
joins its bytes and encodes the final result once. Transcript text accumulates;
the audio ID stays consistent and expiry metadata is retained. Large JSON audio
and transcripts are split into bounded SSE fragments on byte/UTF-8 boundaries
that preserve a complete round trip. Unknown metadata strings are not appended.

## Decisions

`POST /v1/decisions` accepts the native Decisions shape. A minimal request is:

```json
{
  "model": "provider/classifier",
  "input": "The screen is broken.",
  "questions": [
    {"type": "predicate", "name": "damaged", "instructions": "Is it damaged?"}
  ]
}
```

`input` is a string or supported message/function/custom-tool history (`function_call.namespace` allows up to 128 characters; `custom_tool_call.namespace` allows up to 64 characters). User messages support `input_text`, `input_image` and `input_json`; tool outputs support text and images. Developer/system messages accept input text, while assistant messages accept output text or refusals. Histories must pair call IDs with their outputs. Files, audio and item references are rejected.

Questions contain 1–400 predicate, choice or score entries. Each question's `instructions` is a string or a nonempty array of `input_text`, `input_image` and `input_json` parts, without a message role or cache breakpoint. The 128-image request limit combines shared input, tool outputs and all questions. Choices contain 2–255 unique typed string/boolean values; score questions contain 2–10 levels in their declared order. Names are optional and positional.

An `input_json` part has `type` and `data` fields. `data` is an object or an array of objects; nested values may use any JSON type. Each part allows at most 32 container levels, 10,000 values (including containers, excluding object keys) and 256 KiB of compact UTF-8 JSON. Numbers retain their JSON representation. Keys such as `role` and `image_url` inside `data` remain ordinary data and do not create messages or images. JSON parts do not accept cache breakpoints.

Cache key/options follow the native API with `implicit`/`explicit` mode and `30m` TTL. Explicit breakpoints remain on shared text/image parts; questions are outside the reusable prefix. The platform replaces `model` and `safety_identifier` at dispatch. Omitted `stream` is normal; `stream:false` is a local convenience and is stripped. `stream:true`, `stream:null`, unknown top-level fields and native extensions are rejected before dispatch.

The response contains `model`, `answers` and valid native `usage` when available. Answer count, ordering, names, types, choice values, score levels and probabilities are checked against the request. Per-question refusals are valid answers. The public model name replaces the physical one. Usage follows the same four-bucket accounting as Responses: cache-read/write tokens are subsets of input and are subtracted once to obtain ordinary input. Missing or malformed usage uses existing conservative settlement. Pricing remains configured by the deployment; upstream price changes do not update platform prices automatically.

All questions in one request constitute one logical platform call. Existing per-call or token pricing, quotas, reservation, donor reward, idempotent settlement and account-deletion rules apply; there is no new per-question price. Chat minimum-content penalties, transport conversion and tool flattening do not apply to Decisions. Original caller-rule auditing still precedes business rejection and adaptation. Debug dry interception remains a 422 diagnostic result, without upstream traffic or accounting.

## Configuration and lifecycle

Personal endpoints and models retain all five request-adaptation partitions: forwarded headers, fixed headers, body defaults, forced body values and declared native paths. Model sections inherit or replace the chosen endpoint section. Charity model/binding configuration follows its existing scope. Required inputs, identity, protocol state, authorization and output budgets cannot be overwritten through native paths. Sensitive values actually sent upstream participate in response-reflection checks.

All connectors preserve existing acceptance and charging checkpoints. An accepted charity HTTP 200 stops silent retries and resets the key's failure streak even if later decoding fails. Physical SSE is chargeable at accepted headers; JSON becomes complete only after successful validation. Caller delivery, upstream acceptance and protocol completion remain separate facts. Disconnect cancels upstream work. New route kinds are `openai_decisions` and `charity_decisions`; existing log retention, exports and deletion apply. Continuation signatures, reasoning items and request/response bodies are not added to ordinary logs or account exports.

Protocol references: [Google GenerateContent](https://ai.google.dev/api/generate-content), [thought signatures](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures), [Responses create](https://developers.openai.com/api/reference/resources/responses/methods/create), [Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events), and [Decisions create](https://developers.openai.com/api/reference/resources/decisions/methods/create). Compatibility is verified with official structures and controlled HTTP fixtures; this does not establish a provider's model availability or commercial pricing.
