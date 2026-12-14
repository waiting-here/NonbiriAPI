# Direct inference

Call the user site with a [site API key](../README.md#connect-a-client).
Read `GET /v1/models` for the names currently available to that account,
then choose the [HTTP operation](#http-operations) your client sends.
For example, a model that supports embeddings alone cannot answer a chat request.

When configuring a model, check three separate choices.

| Choice | Effect |
| --- | --- |
| [Endpoint protocol](#connector-selection) | Determines how the gateway talks to the provider. An API request that creates an endpoint without `native_services` uses the connector defaults in the table below. |
| Key or donation authorization | New and edited submissions in the web interface grant the chosen protocol's full service set. Existing grants and approved donations keep their saved scope until explicitly changed. |
| Model binding | Select the authorized services this source should use. For a new OpenAI-family binding, the web form preselects Chat Completions where applicable. Choose Responses, embeddings or other services as needed. Edits start from the saved selection. |

At least one selected service must support the model through the routing matrix.
Other authorized services can stay selected. See [connection examples](service-connections.md)
and the [wire contract](api-contract.md) for ownership, model selection,
outbound protection, cancellation, accounting and log rules.

## Connector selection

Choose the endpoint's protocol explicitly. The registry contains these 13 types;
it does not infer a type from a hostname or retry another API after an upstream
failure. Each upstream model must also support the requested operation.

| Connector type | Supported platform operations |
| --- | --- |
| `openai-compatible` | Explicit OpenAI family services below. The default selection authorizes Chat, embeddings and image generation. |
| `openai-chat-completions` | The same explicit OpenAI family services. The default selection authorizes Chat. |
| `openai-responses` | The same explicit OpenAI family services. The default selection authorizes Responses. |
| `anthropic-compatible` | The supported Chat-to-Messages subset. |
| `ai-sdk-gateway-v3` | Chat, bounded Responses conversion, image generation, text embeddings and rerank using specification v3. |
| `ai-sdk-gateway-v4` | The same four service families using specification v4, including common reasoning and embedding dimensions. |
| `google-gemini` | The supported Chat-to-GenerateContent subset. |
| `openai-decisions` | The same explicit OpenAI family services. The default selection authorizes Decisions. |
| `typesafe-systemone` | Native System One, with separate model discovery. |
| `cohere-rerank` | Cohere rerank request, result and billed-unit format. |
| `jina-rerank` | Jina rerank request, result and token format. |
| `siliconflow-rerank` | SiliconFlow rerank request, result and token format. |
| `voyage-rerank` | Voyage rerank request, result and token format. |

OpenAI family endpoints can explicitly select Chat, Responses, compact,
input-token counting, embeddings, image generation/edits/variations, legacy
completions, speech/transcription/translation, moderation, Decisions and rerank.
Rerank requires an explicit supported format. Effective `native_services` is
the authorized endpoint/credential/binding intersection; model `model_types`
separately enables the client interface. A native match is preferred before a
bounded Chat/Responses conversion, and no failed call probes another protocol.
For example, an `openai-responses` binding explicitly authorized for embeddings
can use `/embeddings`; an `openai-chat-completions` binding authorized for
`responses` uses `/responses` directly. The upstream model must support that
service. Gateway defaults to its text service. Select other services explicitly. Existing grants keep their authorized scope.

For OpenAI-shaped direct calls, configure the complete upstream API mount: a base
such as `https://provider.example/v1` receives `/responses`, `/rerank` or the
corresponding resource suffix. The platform does not insert another `/v1`.
HTTP rerank also accepts an optional absolute path on the same origin. For example,
Aliyun Bailian's OpenAI-compatible text rerank uses
`/compatible-api/v1/reranks`; select the generic rerank format and set that path
without changing the base URL used for other operations. See the
[provider's rerank documentation](https://help.aliyun.com/zh/model-studio/rerank).
An empty path retains the usual base URL plus `/rerank`. This setting changes
the destination path only; DashScope's native nested request/response format
and multimodal rerank are not added. Personal settings and management overrides
for donated uses are independent; see [service connections](service-connections.md).

Gateway endpoints also require their complete native mount. Their text, image,
embedding and rerank suffixes and version/model headers are listed in the
[Gateway contract](api-contract.md#24-native-ai-sdk-gateway-v3v4-compatibility).
The version is explicit; the connector never rewrites the base URL or probes
another version. Images default to base64 output; embeddings support float and
base64 in both versions. V3 rejects `dimensions`; v4 validates the returned
dimension. Standard Gateway rerank reports no usage, so existing per-call or
conservative missing-usage settlement applies.

Model `model_types` remains a nonempty array. `chat_completions` and `responses`
are independent choices: an explicit single choice stays single on save and read,
and only enabled platform operations may be called. Creation without
`model_types` still defaults to both; PATCH omission preserves the saved selection.
The v1.3.12 bridge preserves its saved interface selections during upgrade.
[Database upgrades](database-upgrades.md#schema-changes) Other operations
may be selected together, for example `images_generations` and `images_edits`.
Native-service selection and bounded protocol conversion remain separate: an
enabled platform operation may use a supported conversion, but conversion does
not enable a disabled platform interface or add an upstream capability. Operation
names are the path names below with `/v1/` removed and remaining slashes replaced
by underscores, except `chat/completions`, which is `chat_completions`.

## HTTP operations

`GET /v1/models` lists routable platform models; `GET /v1/models/{model}` looks up
one exact platform model. Neither exposes physical credentials or proves that
every operation is supported. POST bodies use the platform model name, including
the reserved `[公益]` prefix for charity models.

| POST path | Input and response transport |
| --- | --- |
| `/v1/chat/completions` | Chat JSON; JSON or SSE response. |
| `/v1/responses` | Inline Responses JSON; JSON or SSE response. |
| `/v1/responses/compact` | Inline Responses JSON; JSON response. |
| `/v1/responses/input_tokens` | Inline Responses JSON; JSON token-count response. |
| `/v1/completions` | Legacy completion JSON; JSON or SSE response. |
| `/v1/embeddings` | Embedding JSON; JSON response. |
| `/v1/images/generations` | Generation JSON; JSON or supported image SSE response. |
| `/v1/images/edits` | Inline image URL objects in JSON or multipart image/mask uploads; JSON or supported image SSE response. |
| `/v1/images/variations` | Multipart image upload; JSON response. |
| `/v1/audio/speech` | Text and built-in voice name in JSON; binary audio or `stream_format:"sse"`. |
| `/v1/audio/transcriptions` | Multipart audio file; JSON, text/subtitles, or supported transcription SSE. |
| `/v1/audio/translations` | Multipart audio file; JSON or text/subtitles. |
| `/v1/moderations` | Text/image moderation JSON; JSON response. |
| `/v1/rerank` | Query and documents in JSON; normalized JSON response. |
| `/v1/decisions` | Native Decisions JSON; JSON response. |
| `/v1/systemone` | Native System One JSON or multipart image input; JSON response. |

The shared request limit defaults to 10 MiB and is configurable from 1–64 MiB.
Multipart framing and file bytes count toward the same complete-body limit;
uploads exist only for that request. Normal direct JSON responses are bounded
to 8 MiB and SSE to 32 MiB, with 256 KiB lines and 1 MiB events. Image operations
and speech use their 64 MiB media bound, including cumulative image/speech SSE;
a smaller configured outbound limit still applies. Each logical request keeps
the existing 1,200-second deadline, including retries and streaming, and up to
900 seconds for upstream response headers.

SSE must reach its operation's valid terminal event. HTTP 200, an empty stream
or clean EOF alone does not establish completion. A failed/incomplete generation
may still report valid usage: the outcome remains failed where required by that
protocol, while credible usage remains available for settlement and logs.
Missing usage is not estimated from text, images, audio duration or document
count. Binary and subtitle responses without usage retain unknown usage.
The result of `/v1/responses/input_tokens` counts an input; it is not evidence
that those tokens were consumed by a generation.

Input-token counting permits omitted or null `input`, including requests with
only instructions or tools. Responses create/compact still require inline
non-null input. Legacy completions accept empty strings in bounded prompt
arrays (at most 2,048 items); embeddings still reject empty inputs. For multipart
transcription with upstream model `whisper-1`, a stream request can return the
known JSON fallback when the requested format is omitted, JSON or verbose JSON.
Other SSE operations and models do not gain a general JSON fallback.

For example, a native stateless Responses request body is:

```json
{"model":"provider/model","input":"Explain this in one sentence.","store":false,"background":false,"stream":false}
```

Responses creation always sends `store:false` and `background:false`; omitted
or null lifecycle controls are normalized, and true is rejected. Compact and
input-token counting use their own native endpoints, without those creation
controls. Persistent IDs such as `previous_response_id`, `conversation` and
`file_id`, stored prompts and tools requiring hosted stored resources are
rejected before dispatch. Ordinary text and function parameter schemas are not
treated as resource references. Native stateless features remain subject to the
selected upstream's support. Existing Chat `store:true` compatibility is
unchanged, subject to the physical key's `force_store_false` policy.

## Chat and Responses conversion

Use an explicitly authorized native route for features outside the conversion
subset. Native-service selection determines the wire, independently of the
OpenAI family's historical type names; compact and input-token counting never
convert to Chat. JSON and SSE conversion preserve valid usage, tool-call
associations and protocol termination; unsupported input is rejected before
sending upstream.

Gateway v3/v4 uses the bounded Responses-to-Chat subset before compiling its
native language-model request, then projects validated Chat output to Responses.
It does not add compact/input-token routes or arbitrary Responses parameters.
The required `store:false` maps to `providerOptions.openai.store` on `openai/*`
targets and rejects on other prefixes; see
[Gateway model controls](gateway-model-controls.md).

When Chat uses the Responses service, messages support text (including `[{"type":"text",...}]` tool outputs and assistant `refusal` blocks), HTTPS/data images (`auto`, `low`, `high`, `original`), function
tools (including omitted zero-arg `parameters`) and complete matched results, tool choice, parallel tools, temperature,
top-p, `verbosity`, reasoning effort (`none` through `max`), `prompt_cache_key`, cache retention, `url_citation` annotations and supported text/JSON formats.
Output limits map to `max_output_tokens`. Omitted Chat function `strict` remains
false. Stop sequences, penalties, non-empty logit bias, multiple candidates and built-in
tools cannot be converted. Bounded encrypted reasoning continuation uses the
explicit extension described in [Responses Chat](content-protocols.md#responses-chat).

When Responses uses the Chat service, input supports inline text and URL/data
images (`auto`, `low`, `high`, `original`), `instructions`, complete function-call/output history (including `[{"type":"input_text",...}]` outputs and `url_citation` annotations), function tools
and choice, `max_output_tokens`, `temperature`, `top_p`, `text.verbosity`, `prompt_cache_key`, `parallel_tool_calls`
and representable `text.format` values (`text`, `json_object`, `json_schema`), without injecting `n:1`.
Text-only content blocks in Chat replies also map to Responses output text.
Omitted Responses function `strict` uses supported strict-schema normalization;
schemas outside that subset need an explicit representable strict setting.
Opaque reasoning or compaction items, audio/files, hosted tools, persistent references and
other unrepresentable fields are rejected. A `reasoning` object containing only
a supported `effort` maps to Chat `reasoning_effort`. A requested reasoning
summary requires a route that can preserve it. Tool flattening and Chat transport
overrides do not add capabilities to native direct operations.

Generated `output_text` with empty annotations/logprobs and assistant refusal
parts can be copied directly into the next inline input. Ordinary Chat
`reasoning_content` and `reasoning` strings map to typed Responses
`reasoning_text` items. Keep the generated item, including its ID, with the
answer and tool calls to restore the same assistant field on the next request.
Terminal partial assistant text can also be replayed after a token limit or
content filter, including its readable reasoning. Tool history still requires
complete calls and matching results.
Switching between representations within one reply, signed native blocks and
provider-specific replay fields require a route that can carry them intact.
Gateway additionally accepts its own reasoning items and bounded continuation
extension, preserving part order and provider metadata.
[Continuation histories](content-protocols.md#continuation-source-and-history-integrity)

Native Responses streams require an explicit completed/incomplete terminal
event. A sparse terminal may supply only identity and usage: omitted object,
status and output are reconstructed from the terminal kind and complete,
identity-consistent item snapshots. Item-done snapshots without indexes use
their known ID or, for complete done-only items, unambiguous receive order.
Explicit empty output remains empty; conflicting identities/status/content,
open items and EOF without a terminal still fail. Text, multiple tool calls and
encrypted reasoning survive reconstruction. Native incomplete status is
retained; converting it to Chat additionally requires a supported incomplete
reason. This compatibility has local fixture coverage; it is not a claim of
validation against every provider or client.

## Rerank

`/v1/rerank` requires a nonempty `query` and 1–1,000 `documents`. Use only one of
`top_n` and `top_k`, from 1 through the document count. The adapter maps the name
to the selected protocol. Cohere, SiliconFlow and Voyage accept text documents
or single-field `{"text":"..."}` objects; Jina and compatible rerank also accept
document objects. Additional provider options must belong to that connector's
closed field set. Rerank has no SSE mode.

```json
{"model":"provider/reranker","query":"Where is the library?","documents":["The library is on Main Street.","The pool closes at six."],"top_n":1,"return_documents":true}
```

The normalized response uses platform model identity and unique source indexes:

```json
{"object":"list","model":"provider/reranker","results":[{"index":0,"relevance_score":0.95,"document":{"text":"The library is on Main Street."}}],"usage":{"search_units":1.25}}
```

`usage` is optional. Cohere reads `meta.billed_units.search_units` independently
of tokens and prefers `meta.billed_units.input_tokens`/`output_tokens` (omitted
output means zero), with legacy `meta.tokens` as fallback. SiliconFlow prefers
`meta.tokens.input_tokens`/`output_tokens`, falling back to root `tokens`.
When valid primary and legacy counts disagree, primary counts are retained
with a mismatch diagnostic; aliases are never summed. Jina, Voyage and compatible
rerank read `usage.total_tokens`. Gateway maps either `top_n` or `top_k` to
`topN`, with the same one-alias and range rules. Token reports normalize to
`prompt_tokens,completion_tokens,total_tokens`. Search units retain exact
millionth-unit precision, independently of token availability; invalid, negative,
overflowing or overprecise reports remain unknown. No unit is inferred from the
number of documents. Models may select `per_request`, `per_token` or
`per_search_unit`; see [pricing and fallback rules](charity-context-pricing.md).

## System One and Decisions

These are separate services and connectors. System One uses `state` and a named
`questions` object with `noul`, `choice`, `score` or `box` questions; Decisions
uses its native `input` and question array. They are not converted into each
other. System One discovery reads the upstream `models[].name` values.

```json
{"model":"provider/system-one","state":{"message":"The package arrived."},"questions":{"arrived":{"type":"noul","instructions":"Has the package arrived?"}}}
```

System One accepts structured state and inline PNG/JPEG assets, or a multipart
body whose first part is named `request` with `Content-Type: application/json`,
followed by named image parts referenced through `assets.*.part`.
Images and box questions require `TypeSafe-Danger-Zone-Images: true`.
`TypeSafe-Danger-Zone-Long-Context: true` is the other supported opt-in. Each must
be a single literal `true` value; arbitrary header values are not forwarded.
There is no streaming mode. Standard `usage.input_tokens` and
`usage.output_tokens` feed the existing accounting buckets.

## Admission and excluded resources

Embeddings, rerank, System One and Decisions are light requests; all other model
operations are heavy. Each user has independent light/heavy concurrency pools,
each shared by personal and charity calls. Defaults are 15 light and 5 heavy.
Charity RPM also has independent windows: defaults are 30 light and 60 heavy.
Both classes still share global user/site RPM and physical-key limits. The five
nullable user overrides, their immediate effect and administrator/strictly
higher steward authority are specified in [user limits](api-contract.md#71-session-configuration-users-and-observability)
and [configuration](configuration.md).

All WebSocket, Realtime, Realtime translation, Live and WebRTC interfaces are
deferred. The public surface excludes Files/Uploads resources, saved Chat or
Responses CRUD, Conversations, background jobs/Batches, vector stores,
containers, persistent agent/session management, organization/project/account
management, training/fine-tuning/evaluations, voice/consent management and
content-provenance checks. A file uploaded within a supported inference request
does not create a persistent file resource. Upstream model availability and
retired model lifetimes remain the provider's responsibility.
