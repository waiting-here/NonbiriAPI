export const rejectionDescriptionKeys: Record<string, string> = {
  'The model settings supplied this field. Check request defaults and overrides on your model and its endpoint.':
    'logs.rejectionSuggestions.The model settings supplied this field. Check request defaults and overrides on your model and its endpoint.',
  'The shared model settings supplied this field. Choose another model or ask an operator to check request adaptation on the model and its bindings.':
    'logs.rejectionSuggestions.The shared model settings supplied this field. Choose another model or ask an operator to check request adaptation on the model and its bindings.',
  'Stop sending this penalty in your client. Setting it to 0 still sends it. Choose a model that supports it if you need it.':
    'logs.rejectionSuggestions.Stop sending this penalty in your client. Setting it to 0 still sends it. Choose a model that supports it if you need it.',
  'Select a valid effort in your client or omit the field for automatic selection. Recognized values are none, minimal, low, medium, high, xhigh and max. Availability depends on the model.':
    'logs.rejectionSuggestions.Select a valid effort in your client or omit the field for automatic selection. Recognized values are none, minimal, low, medium, high, xhigh and max. Availability depends on the model.',
  'Use automatic reasoning effort in your client or choose a model that supports the requested level. To disable reasoning, select a model that allows it.':
    'logs.rejectionSuggestions.Use automatic reasoning effort in your client or choose a model that supports the requested level. To disable reasoning, select a model that allows it.',
  'This protocol cannot preserve the reasoning setting. Choose a model that supports it or omit the setting in your client.':
    'logs.rejectionSuggestions.This protocol cannot preserve the reasoning setting. Choose a model that supports it or omit the setting in your client.',
  'Your client sent a cache marker. Choose a model that supports it or stop sending the marker in your client.':
    'logs.rejectionSuggestions.Your client sent a cache marker. Choose a model that supports it or stop sending the marker in your client.',
  'Check the cache marker in your client. Use type ephemeral and omit ttl or set it to 5m or 1h.':
    'logs.rejectionSuggestions.Check the cache marker in your client. Use type ephemeral and omit ttl or set it to 5m or 1h.',
  'Send only one of temperature and top_p from your client or choose a model that supports both.':
    'logs.rejectionSuggestions.Send only one of temperature and top_p from your client or choose a model that supports both.',
  'Set temperature in your client to a number from 0 through 2.':
    'logs.rejectionSuggestions.Set temperature in your client to a number from 0 through 2.',
  'Set this parameter in your client to a number from 0 through 1.':
    'logs.rejectionSuggestions.Set this parameter in your client to a number from 0 through 1.',
  'Omit this sampling parameter in your client or select a model that supports it.':
    'logs.rejectionSuggestions.Omit this sampling parameter in your client or select a model that supports it.',
  'expected a number from -2 to 2': 'logs.rejectionDescriptions.expected a number from -2 to 2',
  'Set the penalty to a number from -2 through 2.':
    'logs.rejectionSuggestions.Set the penalty to a number from -2 through 2.',
  'expected 1 to 4096 messages': 'logs.rejectionDescriptions.expected 1 to 4096 messages',
  'message attribute cannot be preserved by Gemini':
    'logs.rejectionDescriptions.message attribute cannot be preserved by Gemini',
  'the native message cannot represent a participant name':
    'logs.rejectionDescriptions.the native message cannot represent a participant name',
  'message contains an unsupported attribute':
    'logs.rejectionDescriptions.message contains an unsupported attribute',
  'expected a supported message role':
    'logs.rejectionDescriptions.expected a supported message role',
  'tool results must follow their assistant call before the next turn':
    'logs.rejectionDescriptions.tool results must follow their assistant call before the next turn',
  'Gemini accepts system and developer instructions only before conversation turns':
    'logs.rejectionDescriptions.Gemini accepts system and developer instructions only before conversation turns',
  'message attribute is not valid for this role':
    'logs.rejectionDescriptions.message attribute is not valid for this role',
  'tool result must match an unanswered tool call':
    'logs.rejectionDescriptions.tool result must match an unanswered tool call',
  'tool result content must be a string':
    'logs.rejectionDescriptions.tool result content must be a string',
  'assistant reasoning content must be a string':
    'logs.rejectionDescriptions.assistant reasoning content must be a string',
  'invalid Google continuation metadata':
    'logs.rejectionDescriptions.invalid Google continuation metadata',
  'conflicting Google thought signatures':
    'logs.rejectionDescriptions.conflicting Google thought signatures',
  'thought signature has no matching message part':
    'logs.rejectionDescriptions.thought signature has no matching message part',
  'expected an array of up to 128 function calls':
    'logs.rejectionDescriptions.expected an array of up to 128 function calls',
  'expected a function call with supported attributes':
    'logs.rejectionDescriptions.expected a function call with supported attributes',
  'expected a unique nonempty tool call ID of at most 128 bytes':
    'logs.rejectionDescriptions.expected a unique nonempty tool call ID of at most 128 bytes',
  'expected a function object containing name and arguments':
    'logs.rejectionDescriptions.expected a function object containing name and arguments',
  'expected a supported function name':
    'logs.rejectionDescriptions.expected a supported function name',
  'function arguments must be a JSON object encoded as a string':
    'logs.rejectionDescriptions.function arguments must be a JSON object encoded as a string',
  'Google continuation parts do not match the assistant history':
    'logs.rejectionDescriptions.Google continuation parts do not match the assistant history',
  'a conversation turn needs content or an assistant tool call':
    'logs.rejectionDescriptions.a conversation turn needs content or an assistant tool call',
  'assistant tool calls are missing one or more results':
    'logs.rejectionDescriptions.assistant tool calls are missing one or more results',
  'at least one conversation turn must follow the instructions':
    'logs.rejectionDescriptions.at least one conversation turn must follow the instructions',
  'expected text or an array of supported content blocks':
    'logs.rejectionDescriptions.expected text or an array of supported content blocks',
  'expected a content block object': 'logs.rejectionDescriptions.expected a content block object',
  'content block contains an unsupported attribute':
    'logs.rejectionDescriptions.content block contains an unsupported attribute',
  'text block must contain a string': 'logs.rejectionDescriptions.text block must contain a string',
  'unsupported Gemini content block type':
    'logs.rejectionDescriptions.unsupported Gemini content block type',
  'image content requires a user message':
    'logs.rejectionDescriptions.image content requires a user message',
  'expected an image URL object containing url and optional detail':
    'logs.rejectionDescriptions.expected an image URL object containing url and optional detail',
  'Gemini image detail must be auto or omitted':
    'logs.rejectionDescriptions.Gemini image detail must be auto or omitted',
  'Gemini requires an inline base64 PNG, JPEG, GIF or WebP image':
    'logs.rejectionDescriptions.Gemini requires an inline base64 PNG, JPEG, GIF or WebP image',
  'reasoning effort conflicts with native thinking settings':
    'logs.rejectionDescriptions.reasoning effort conflicts with native thinking settings',
  'sampling parameter is not supported by this model':
    'logs.rejectionDescriptions.sampling parameter is not supported by this model',
  'expected a number from -2 inclusive to 2 exclusive':
    'logs.rejectionDescriptions.expected a number from -2 inclusive to 2 exclusive',
  'expected a signed 32-bit integer': 'logs.rejectionDescriptions.expected a signed 32-bit integer',
  'native thinking setting is not supported by this model':
    'logs.rejectionDescriptions.native thinking setting is not supported by this model',
  'Send a nonempty messages array with at most 4096 entries.':
    'logs.rejectionSuggestions.Send a nonempty messages array with at most 4096 entries.',
  'Remove the unsupported attribute if it is optional, or choose a protocol that preserves it.':
    'logs.rejectionSuggestions.Remove the unsupported attribute if it is optional, or choose a protocol that preserves it.',
  'Use user, assistant, tool, system or developer under the configured role policy.':
    'logs.rejectionSuggestions.Use user, assistant, tool, system or developer under the configured role policy.',
  'Keep initial instructions at the start. For instructions that must take effect mid-conversation, choose a protocol that supports that position.':
    'logs.rejectionSuggestions.Keep initial instructions at the start. For instructions that must take effect mid-conversation, choose a protocol that supports that position.',
  'Place tool calls and reasoning on assistant messages, and tool_call_id on the matching tool result.':
    'logs.rejectionSuggestions.Place tool calls and reasoning on assistant messages, and tool_call_id on the matching tool result.',
  'Return one tool message per call ID, immediately after the assistant call and before the next turn.':
    'logs.rejectionSuggestions.Return one tool message per call ID, immediately after the assistant call and before the next turn.',
  'Send the tool output as a string, serializing any structured result as JSON.':
    'logs.rejectionSuggestions.Send the tool output as a string, serializing any structured result as JSON.',
  'Send reasoning_content as text or omit the empty field.':
    'logs.rejectionSuggestions.Send reasoning_content as text or omit the empty field.',
  'Send the original signature in either thoughtSignature or thought_signature and remove the conflicting value.':
    'logs.rejectionSuggestions.Send the original signature in either thoughtSignature or thought_signature and remove the conflicting value.',
  'Replay the original assistant response with its matching Google parts, tool calls and signatures.':
    'logs.rejectionSuggestions.Replay the original assistant response with its matching Google parts, tool calls and signatures.',
  'Use a tool_calls array of function entries with an ID, function name and arguments.':
    'logs.rejectionSuggestions.Use a tool_calls array of function entries with an ID, function name and arguments.',
  'Use 1 to 64 ASCII letters, digits, underscores, dots, colons or hyphens, starting with a letter or underscore.':
    'logs.rejectionSuggestions.Use 1 to 64 ASCII letters, digits, underscores, dots, colons or hyphens, starting with a letter or underscore.',
  'Serialize the function arguments as one JSON object, using {} for no arguments.':
    'logs.rejectionSuggestions.Serialize the function arguments as one JSON object, using {} for no arguments.',
  'Include a conversation turn with text, supported content blocks or an assistant tool call.':
    'logs.rejectionSuggestions.Include a conversation turn with text, supported content blocks or an assistant tool call.',
  'Send text or an array of text blocks and supported user image_url blocks.':
    'logs.rejectionSuggestions.Send text or an array of text blocks and supported user image_url blocks.',
  'Put the image in a user message or choose a protocol that supports images in this role.':
    'logs.rejectionSuggestions.Put the image in a user message or choose a protocol that supports images in this role.',
  'Use image_url.url with a base64 data URL for a PNG, JPEG, GIF or WebP image.':
    'logs.rejectionSuggestions.Use image_url.url with a base64 data URL for a PNG, JPEG, GIF or WebP image.',
  'Set image_url.detail to auto or omit it, or use a protocol supporting the requested detail.':
    'logs.rejectionSuggestions.Set image_url.detail to auto or omit it, or use a protocol supporting the requested detail.',
  'Keep either reasoning_effort or the native thinking level or budget.':
    'logs.rejectionSuggestions.Keep either reasoning_effort or the native thinking level or budget.',
  'Omit the setting or choose a model that supports it.':
    'logs.rejectionSuggestions.Omit the setting or choose a model that supports it.',
  'Set the penalty to a number greater than or equal to -2 and less than 2.':
    'logs.rejectionSuggestions.Set the penalty to a number greater than or equal to -2 and less than 2.',
  'Use an integer from -2147483648 through 2147483647.':
    'logs.rejectionSuggestions.Use an integer from -2147483648 through 2147483647.',
  'This entry did not record the unsupported field name. Retry the request to capture its location.':
    'logs.rejectionDescriptions.This entry did not record the unsupported field name. Retry the request to capture its location.',
  'The field name is omitted for privacy. Check its position in the top-level request fields after configured overrides; numbering starts at 1.':
    'logs.rejectionDescriptions.The field name is omitted for privacy. Check its position in the top-level request fields after configured overrides; numbering starts at 1.',
  'tool thinking requires the original signed content blocks':
    'logs.rejectionDescriptions.tool thinking requires the original signed content blocks',
  'expected a supported thinking configuration':
    'logs.rejectionDescriptions.expected a supported thinking configuration',
  'expected summarized, omitted, or updates':
    'logs.rejectionDescriptions.expected summarized, omitted, or updates',
  'this model uses adaptive thinking and does not support a manual budget':
    'logs.rejectionDescriptions.this model uses adaptive thinking and does not support a manual budget',
  'manual thinking requires auto or none tool choice':
    'logs.rejectionDescriptions.manual thinking requires auto or none tool choice',
  'manual thinking requires an integer budget of at least 1024':
    'logs.rejectionDescriptions.manual thinking requires an integer budget of at least 1024',
  'the thinking budget must be below max_tokens without supported interleaved thinking':
    'logs.rejectionDescriptions.the thinking budget must be below max_tokens without supported interleaved thinking',
  'this thinking mode does not accept a manual budget':
    'logs.rejectionDescriptions.this thinking mode does not accept a manual budget',
  'this model requires manual thinking with a budget':
    'logs.rejectionDescriptions.this model requires manual thinking with a budget',
  'this model does not support forced tool use':
    'logs.rejectionDescriptions.this model does not support forced tool use',
  'unsupported thinking mode': 'logs.rejectionDescriptions.unsupported thinking mode',
  'expected supported continuation parts and metadata':
    'logs.rejectionDescriptions.expected supported continuation parts and metadata',
  'continuation parts must match the assistant message':
    'logs.rejectionDescriptions.continuation parts must match the assistant message',
  'provider continuation requires the original permitted model connection':
    'logs.rejectionDescriptions.provider continuation requires the original permitted model connection',
  'query parameters are not supported':
    'logs.rejectionDescriptions.query parameters are not supported',
  'expected application/json with optional UTF-8 charset':
    'logs.rejectionDescriptions.expected application/json with optional UTF-8 charset',
  'content encoding is not supported':
    'logs.rejectionDescriptions.content encoding is not supported',
  'request body could not be read': 'logs.rejectionDescriptions.request body could not be read',
  'request body exceeds the configured limit':
    'logs.rejectionDescriptions.request body exceeds the configured limit',
  'expected one valid UTF-8 JSON object':
    'logs.rejectionDescriptions.expected one valid UTF-8 JSON object',
  'too many top-level fields': 'logs.rejectionDescriptions.too many top-level fields',
  'invalid top-level field name': 'logs.rejectionDescriptions.invalid top-level field name',
  'duplicate top-level field': 'logs.rejectionDescriptions.duplicate top-level field',
  'trailing JSON values are not allowed':
    'logs.rejectionDescriptions.trailing JSON values are not allowed',
  'required field is missing': 'logs.rejectionDescriptions.required field is missing',
  'expected a nonempty model name of at most 133 characters without control characters':
    'logs.rejectionDescriptions.expected a nonempty model name of at most 133 characters without control characters',
  'expected a boolean or null': 'logs.rejectionDescriptions.expected a boolean or null',
  'expected false or null': 'logs.rejectionDescriptions.expected false or null',
  'expected false; embeddings do not support streaming':
    'logs.rejectionDescriptions.expected false; embeddings do not support streaming',
  'expected a nonempty string': 'logs.rejectionDescriptions.expected a nonempty string',
  'expected a nonempty string, token array, or batch of at most 2048 inputs':
    'logs.rejectionDescriptions.expected a nonempty string, token array, or batch of at most 2048 inputs',
  'expected float or base64': 'logs.rejectionDescriptions.expected float or base64',
  'expected a positive integer up to 2147483647':
    'logs.rejectionDescriptions.expected a positive integer up to 2147483647',
  'expected a string of at most 512 characters without control characters':
    'logs.rejectionDescriptions.expected a string of at most 512 characters without control characters',
  'expected an object or null': 'logs.rejectionDescriptions.expected an object or null',
  'GET model discovery does not accept a request body':
    'logs.rejectionDescriptions.GET model discovery does not accept a request body',
  'model identity is invalid or ambiguous':
    'logs.rejectionDescriptions.model identity is invalid or ambiguous',
  'model was not found or is unavailable':
    'logs.rejectionDescriptions.model was not found or is unavailable',
  'account level does not allow this model':
    'logs.rejectionDescriptions.account level does not allow this model',
  'unsupported operation': 'logs.rejectionDescriptions.unsupported operation',
  'unsupported request feature or unknown field':
    'logs.rejectionDescriptions.unsupported request feature or unknown field',
  'request cannot be represented by this connector':
    'logs.rejectionDescriptions.request cannot be represented by this connector',
  'output budget exceeds the configured model limit':
    'logs.rejectionDescriptions.output budget exceeds the configured model limit',
  'unsupported effort value': 'logs.rejectionDescriptions.unsupported effort value',
  'effort is not enabled for this model':
    'logs.rejectionDescriptions.effort is not enabled for this model',
  'expected a boolean': 'logs.rejectionDescriptions.expected a boolean',
  'only false is allowed by the configured omission policy':
    'logs.rejectionDescriptions.only false is allowed by the configured omission policy',
  'storage control is not verified for this model':
    'logs.rejectionDescriptions.storage control is not verified for this model',
  'unsupported top-level field': 'logs.rejectionDescriptions.unsupported top-level field',
  'expected an integer from 1 to 2147483647':
    'logs.rejectionDescriptions.expected an integer from 1 to 2147483647',
  'conflicting output budgets': 'logs.rejectionDescriptions.conflicting output budgets',
  'native extension conflicts with translated controls':
    'logs.rejectionDescriptions.native extension conflicts with translated controls',
  'configured provider cannot require a tool call':
    'logs.rejectionDescriptions.configured provider cannot require a tool call',
  'configured provider requires a value from 0 to 1':
    'logs.rejectionDescriptions.configured provider requires a value from 0 to 1',
  'configured provider omits top_p when temperature is present':
    'logs.rejectionDescriptions.configured provider omits top_p when temperature is present',
  'configured provider would omit this field':
    'logs.rejectionDescriptions.configured provider would omit this field',
  'expected text or text blocks': 'logs.rejectionDescriptions.expected text or text blocks',
  'only text blocks are supported': 'logs.rejectionDescriptions.only text blocks are supported',
  'an intermediate tool-result cache position cannot be represented':
    'logs.rejectionDescriptions.an intermediate tool-result cache position cannot be represented',
  'OpenAI key storage policy is incompatible with this connector':
    'logs.rejectionDescriptions.OpenAI key storage policy is incompatible with this connector',
  'stream options cannot be converted':
    'logs.rejectionDescriptions.stream options cannot be converted',
  'role cannot be passed through to this connector':
    'logs.rejectionDescriptions.role cannot be passed through to this connector',
  'messages could not be restored from flattened tool calls':
    'logs.rejectionDescriptions.messages could not be restored from flattened tool calls',
  'messages do not match the configured role policy':
    'logs.rejectionDescriptions.messages do not match the configured role policy',
  'no connector supports the required request features':
    'logs.rejectionDescriptions.no connector supports the required request features',
  'request adaptation contains an unsupported field or value':
    'logs.rejectionDescriptions.request adaptation contains an unsupported field or value',
  'expected an ephemeral cache marker':
    'logs.rejectionDescriptions.expected an ephemeral cache marker',
  'cache lifetime must be 5m or 1h': 'logs.rejectionDescriptions.cache lifetime must be 5m or 1h',
  'cache mapping is not enabled for this model':
    'logs.rejectionDescriptions.cache mapping is not enabled for this model',
  'duplicate cache controls': 'logs.rejectionDescriptions.duplicate cache controls',
  'no eligible cache block': 'logs.rejectionDescriptions.no eligible cache block',
  'final cache block has a conflicting lifetime':
    'logs.rejectionDescriptions.final cache block has a conflicting lifetime',
  'at most four cache breakpoints are allowed':
    'logs.rejectionDescriptions.at most four cache breakpoints are allowed',
  '1h cache breakpoints must precede 5m cache breakpoints':
    'logs.rejectionDescriptions.1h cache breakpoints must precede 5m cache breakpoints',
  'expected an array of message objects':
    'logs.rejectionDescriptions.expected an array of message objects',
  'expected a message object': 'logs.rejectionDescriptions.expected a message object',
  'content block type and text must be strings':
    'logs.rejectionDescriptions.content block type and text must be strings',
  'Gateway image generation does not support streaming':
    'logs.rejectionDescriptions.Gateway image generation does not support streaming',
  'Gateway images require b64_json': 'logs.rejectionDescriptions.Gateway images require b64_json',
  'Responses fields cannot be represented by the selected Chat protocol':
    'logs.rejectionDescriptions.Responses fields cannot be represented by the selected Chat protocol',
  'Responses input cannot be represented as complete Chat messages':
    'logs.rejectionDescriptions.Responses input cannot be represented as complete Chat messages',
  'System One option headers require a single true value; images and box questions require the images opt-in':
    'logs.rejectionDescriptions.System One option headers require a single true value; images and box questions require the images opt-in',
  'a nonempty prompt is required': 'logs.rejectionDescriptions.a nonempty prompt is required',
  'a query and 1 to 1000 documents are required':
    'logs.rejectionDescriptions.a query and 1 to 1000 documents are required',
  'a query is required': 'logs.rejectionDescriptions.a query is required',
  'a required inference field cannot be excluded':
    'logs.rejectionDescriptions.a required inference field cannot be excluded',
  'a text prompt is required': 'logs.rejectionDescriptions.a text prompt is required',
  'an uploaded audio file is required':
    'logs.rejectionDescriptions.an uploaded audio file is required',
  'decisions do not support streaming':
    'logs.rejectionDescriptions.decisions do not support streaming',
  'dimensions require Gateway v4': 'logs.rejectionDescriptions.dimensions require Gateway v4',
  'duplicate multipart field': 'logs.rejectionDescriptions.duplicate multipart field',
  'expected 1 to 1000 documents': 'logs.rejectionDescriptions.expected 1 to 1000 documents',
  'expected 1 to 400 predicate, choice, or score questions within request limits':
    'logs.rejectionDescriptions.expected 1 to 400 predicate, choice, or score questions within request limits',
  'expected a Gateway embedding request':
    'logs.rejectionDescriptions.expected a Gateway embedding request',
  'expected a Gateway endpoint': 'logs.rejectionDescriptions.expected a Gateway endpoint',
  'expected a count no larger than documents':
    'logs.rejectionDescriptions.expected a count no larger than documents',
  'expected a nonempty message array with matching tool calls':
    'logs.rejectionDescriptions.expected a nonempty message array with matching tool calls',
  'expected a nonempty query': 'logs.rejectionDescriptions.expected a nonempty query',
  'expected a number': 'logs.rejectionDescriptions.expected a number',
  'expected a number within the supported sampling range':
    'logs.rejectionDescriptions.expected a number within the supported sampling range',
  'expected a positive count no larger than documents':
    'logs.rejectionDescriptions.expected a positive count no larger than documents',
  'expected a safely representable integer':
    'logs.rejectionDescriptions.expected a safely representable integer',
  'expected a string of at most 128 characters or null':
    'logs.rejectionDescriptions.expected a string of at most 128 characters or null',
  'expected a string of at most 64 characters or null':
    'logs.rejectionDescriptions.expected a string of at most 64 characters or null',
  'expected a string without control characters':
    'logs.rejectionDescriptions.expected a string without control characters',
  'expected a supported tool choice': 'logs.rejectionDescriptions.expected a supported tool choice',
  'expected a valid model name': 'logs.rejectionDescriptions.expected a valid model name',
  'expected an array of supported function tools':
    'logs.rejectionDescriptions.expected an array of supported function tools',
  'expected an image count from 1 to 10':
    'logs.rejectionDescriptions.expected an image count from 1 to 10',
  'expected an image generation request':
    'logs.rejectionDescriptions.expected an image generation request',
  'expected an integer from 1 to 128':
    'logs.rejectionDescriptions.expected an integer from 1 to 128',
  'expected an integer in the supported range':
    'logs.rejectionDescriptions.expected an integer in the supported range',
  'expected audio or sse': 'logs.rejectionDescriptions.expected audio or sse',
  'expected false for this connector':
    'logs.rejectionDescriptions.expected false for this connector',
  'expected inline text or input items':
    'logs.rejectionDescriptions.expected inline text or input items',
  'expected multipart/form-data with a boundary':
    'logs.rejectionDescriptions.expected multipart/form-data with a boundary',
  'expected one JSON object': 'logs.rejectionDescriptions.expected one JSON object',
  'expected only include_usage with a boolean value':
    'logs.rejectionDescriptions.expected only include_usage with a boolean value',
  'expected strings or document objects':
    'logs.rejectionDescriptions.expected strings or document objects',
  'expected supported messages or matching tool history with at most 128 images':
    'logs.rejectionDescriptions.expected supported messages or matching tool history with at most 128 images',
  'expected supported stop sequences':
    'logs.rejectionDescriptions.expected supported stop sequences',
  'expected text, tokens, or a nonempty batch':
    'logs.rejectionDescriptions.expected text, tokens, or a nonempty batch',
  'expected the integer 1': 'logs.rejectionDescriptions.expected the integer 1',
  'expected two positive integers separated by x':
    'logs.rejectionDescriptions.expected two positive integers separated by x',
  'expected two positive integers separated by :':
    'logs.rejectionDescriptions.expected two positive integers separated by :',
  'field cannot be represented by this connector':
    'logs.rejectionDescriptions.field cannot be represented by this connector',
  'inline image URLs or uploaded image parts are required':
    'logs.rejectionDescriptions.inline image URLs or uploaded image parts are required',
  'inline input is required': 'logs.rejectionDescriptions.inline input is required',
  'invalid System One request field': 'logs.rejectionDescriptions.invalid System One request field',
  'invalid multipart body': 'logs.rejectionDescriptions.invalid multipart body',
  'invalid multipart field': 'logs.rejectionDescriptions.invalid multipart field',
  'invalid number of uploaded files': 'logs.rejectionDescriptions.invalid number of uploaded files',
  'invalid upload': 'logs.rejectionDescriptions.invalid upload',
  'invalid upload content type': 'logs.rejectionDescriptions.invalid upload content type',
  'mixed text and object documents cannot be represented':
    'logs.rejectionDescriptions.mixed text and object documents cannot be represented',
  'model does not support this request type':
    'logs.rejectionDescriptions.model does not support this request type',
  'moderations do not support streaming':
    'logs.rejectionDescriptions.moderations do not support streaming',
  'multipart text fields must be UTF-8':
    'logs.rejectionDescriptions.multipart text fields must be UTF-8',
  'native extension conflicts with translated input':
    'logs.rejectionDescriptions.native extension conflicts with translated input',
  'only rerank is supported by this entry point':
    'logs.rejectionDescriptions.only rerank is supported by this entry point',
  'only text embedding inputs are supported':
    'logs.rejectionDescriptions.only text embedding inputs are supported',
  'persistent and background requests are not supported':
    'logs.rejectionDescriptions.persistent and background requests are not supported',
  'persistent resource references are not supported':
    'logs.rejectionDescriptions.persistent resource references are not supported',
  'request validation failed without a recorded field':
    'logs.rejectionDescriptions.request validation failed without a recorded field',
  'rerank does not support streaming':
    'logs.rejectionDescriptions.rerank does not support streaming',
  'rerank field is not supported by the selected protocol':
    'logs.rejectionDescriptions.rerank field is not supported by the selected protocol',
  'stored prompt references are not supported':
    'logs.rejectionDescriptions.stored prompt references are not supported',
  'text input and a built-in voice name are required':
    'logs.rejectionDescriptions.text input and a built-in voice name are required',
  'text or image input is required': 'logs.rejectionDescriptions.text or image input is required',
  'the first multipart part must contain the JSON request':
    'logs.rejectionDescriptions.the first multipart part must contain the JSON request',
  'the selected protocol requires text documents':
    'logs.rejectionDescriptions.the selected protocol requires text documents',
  'this operation does not support streaming':
    'logs.rejectionDescriptions.this operation does not support streaming',
  'too many completion results': 'logs.rejectionDescriptions.too many completion results',
  'tool flattening is unavailable for Responses conversion':
    'logs.rejectionDescriptions.tool flattening is unavailable for Responses conversion',
  'tools requiring hosted resources are not supported':
    'logs.rejectionDescriptions.tools requiring hosted resources are not supported',
  'translations do not support streaming':
    'logs.rejectionDescriptions.translations do not support streaming',
  'unsupported Gateway image field': 'logs.rejectionDescriptions.unsupported Gateway image field',
  'unsupported Gateway rerank field': 'logs.rejectionDescriptions.unsupported Gateway rerank field',
  'unsupported audio upload field': 'logs.rejectionDescriptions.unsupported audio upload field',
  'unsupported cache options': 'logs.rejectionDescriptions.unsupported cache options',
  'unsupported decisions field': 'logs.rejectionDescriptions.unsupported decisions field',
  'unsupported embedding field': 'logs.rejectionDescriptions.unsupported embedding field',
  'unsupported image upload field': 'logs.rejectionDescriptions.unsupported image upload field',
  'unsupported message role or content':
    'logs.rejectionDescriptions.unsupported message role or content',
  'use only one result count field': 'logs.rejectionDescriptions.use only one result count field',
  'variations do not support streaming':
    'logs.rejectionDescriptions.variations do not support streaming',
  'expected valid and consistent output-token limits':
    'logs.rejectionDescriptions.expected valid and consistent output-token limits',
  'Remove URL query parameters and send supported fields in the JSON body.':
    'logs.rejectionSuggestions.Remove URL query parameters and send supported fields in the JSON body.',
  'Send an uncompressed UTF-8 JSON body with Content-Type: application/json.':
    'logs.rejectionSuggestions.Send an uncompressed UTF-8 JSON body with Content-Type: application/json.',
  'Send the complete request body and retry the request.':
    'logs.rejectionSuggestions.Send the complete request body and retry the request.',
  'Send one valid JSON object with each top-level field appearing once.':
    'logs.rejectionSuggestions.Send one valid JSON object with each top-level field appearing once.',
  'Use one output-token limit, or give both limit fields the same value.':
    'logs.rejectionSuggestions.Use one output-token limit, or give both limit fields the same value.',
  'Choose an available model from the model list for this account.':
    'logs.rejectionSuggestions.Choose an available model from the model list for this account.',
  'Add the required field using the format expected by this API.':
    'logs.rejectionSuggestions.Add the required field using the format expected by this API.',
  'Add more message text to meet the minimum content length.':
    'logs.rejectionSuggestions.Add more message text to meet the minimum content length.',
  'Remove or adjust the unsupported option, or choose a model that supports it.':
    'logs.rejectionSuggestions.Remove or adjust the unsupported option, or choose a model that supports it.',
  'Check message roles, content blocks and matching tool-call IDs.':
    'logs.rejectionSuggestions.Check message roles, content blocks and matching tool-call IDs.',
  'Check function definitions and select a tool declared in the request.':
    'logs.rejectionSuggestions.Check function definitions and select a tool declared in the request.',
  'Set a positive integer within the model limit and keep output-token limits consistent.':
    'logs.rejectionSuggestions.Set a positive integer within the model limit and keep output-token limits consistent.',
  'Use a supported streaming value and valid stream options.':
    'logs.rejectionSuggestions.Use a supported streaming value and valid stream options.',
  'Embeddings return one response. Omit stream or set it to false or null.':
    'logs.rejectionSuggestions.Embeddings return one response. Omit stream or set it to false or null.',
  'Correct the field type or value according to the stated requirement.':
    'logs.rejectionSuggestions.Correct the field type or value according to the stated requirement.',
  "Omit this option. To keep it, choose a model that supports it or ask an operator to check the model's upstream bindings.":
    "logs.rejectionSuggestions.Omit this option. To keep it, choose a model that supports it or ask an operator to check the model's upstream bindings.",
  'Use complete Chat messages or choose a model with native Responses support.':
    'logs.rejectionSuggestions.Use complete Chat messages or choose a model with native Responses support.',
  'Turn off tool flattening or choose a model with a source that supports it.':
    'logs.rejectionSuggestions.Turn off tool flattening or choose a model with a source that supports it.',
  'no usable model resource is available for this request':
    'logs.rejectionDescriptions.no usable model resource is available for this request',
  'the model connection has reached its per-minute request limit':
    'logs.rejectionDescriptions.the model connection has reached its per-minute request limit',
  'the model connection has reached its concurrent request limit':
    'logs.rejectionDescriptions.the model connection has reached its concurrent request limit',
  'the model connection has reached both its per-minute and concurrent request limits':
    'logs.rejectionDescriptions.the model connection has reached both its per-minute and concurrent request limits',
  'the waiting queue for the model connection is full':
    'logs.rejectionDescriptions.the waiting queue for the model connection is full',
  'the request deadline expired while waiting for a model connection':
    'logs.rejectionDescriptions.the request deadline expired while waiting for a model connection',
  'the model usage budget could not cover this request':
    'logs.rejectionDescriptions.the model usage budget could not cover this request',
  'the model connection is temporarily in cooldown':
    'logs.rejectionDescriptions.the model connection is temporarily in cooldown',
  'the model connections were unavailable for different reasons':
    'logs.rejectionDescriptions.the model connections were unavailable for different reasons',
  'the platform could not reserve routing space for this request':
    'logs.rejectionDescriptions.the platform could not reserve routing space for this request',
  'the platform could not record a new usage reservation':
    'logs.rejectionDescriptions.the platform could not record a new usage reservation',
  'the accounting service was busy while processing this request':
    'logs.rejectionDescriptions.the accounting service was busy while processing this request',
  'the accounting service has no room for a new reservation':
    'logs.rejectionDescriptions.the accounting service has no room for a new reservation',
  'Space out requests and retry after the rate window advances.':
    'logs.rejectionSuggestions.Space out requests and retry after the rate window advances.',
  'Wait for an active request to finish or choose another available model.':
    'logs.rejectionSuggestions.Wait for an active request to finish or choose another available model.',
  'Reduce parallel requests and retry after the rate window advances.':
    'logs.rejectionSuggestions.Reduce parallel requests and retry after the rate window advances.',
  'Wait before retrying or choose another available model.':
    'logs.rejectionSuggestions.Wait before retrying or choose another available model.',
  'Choose another available model or ask an operator to check the model usage budget.':
    'logs.rejectionSuggestions.Choose another available model or ask an operator to check the model usage budget.',
  'Retry later. If this persists, share the request ID with an operator.':
    'logs.rejectionSuggestions.Retry later. If this persists, share the request ID with an operator.',
  'Wait briefly before retrying.': 'logs.rejectionSuggestions.Wait briefly before retrying.',
  'Share the request ID with an operator so they can check accounting storage.':
    'logs.rejectionSuggestions.Share the request ID with an operator so they can check accounting storage.',
  'shared model resources are temporarily at capacity':
    'logs.rejectionDescriptions.shared model resources are temporarily at capacity',
  'No upstream request was sent. Retry later or choose another available model.':
    'logs.rejectionSuggestions.No upstream request was sent. Retry later or choose another available model.',
  'The specific cause was not recorded. Share the request ID with support if the problem persists.':
    'logs.rejectionSuggestions.The specific cause was not recorded. Share the request ID with support if the problem persists.',
};
