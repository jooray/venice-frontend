# Venice API Overview for This Front-End

## Authentication
Use `Authorization: Bearer <API_KEY>`.

## Dynamic catalog endpoints
- `GET /models?type=all`
- `GET /models/traits?type=text`
- `GET /models/compatibility_mapping`
- `GET /image/styles`

## Video workflow
1. `POST /video/quote`
2. `POST /video/queue`
3. `POST /video/retrieve`
4. `POST /video/complete`

Successful queue responses return:
- `model`
- `queue_id`

Retrieve responses return either:
- JSON with `status = PROCESSING`, `average_execution_time`, `execution_duration`
- Binary `video/mp4` when the asset is ready

## Image workflow
- `POST /image/generate`
- `POST /image/edit`
- `POST /image/multi-edit`
- `POST /image/upscale`
- `POST /image/background-remove`

Generate responses commonly return JSON with a `data` array containing `url` or `b64_json` image payloads.

## Chat workflow
- `POST /chat/completions`

Important Venice-specific request options live under `venice_parameters`, including:
- `include_venice_system_prompt`
- `strip_thinking_response`
- `enable_web_search`
- `enable_web_scraping`
- `enable_web_citations`
- `disable_thinking`

## Common errors
- 400 invalid request
- 401 auth failed
- 402 insufficient balance
- 404 missing media
- 413 payload too large
- 422 content violation
- 429 rate limit exceeded
- 500 inference failure
- 503 model at capacity

## Relevant response headers
- `CF-RAY`
- `x-venice-is-blurred`
- `x-venice-is-content-violation`
- `x-venice-model-id`
- `x-venice-model-name`
- `x-venice-model-deprecation-warning`
- `x-venice-model-deprecation-date`
