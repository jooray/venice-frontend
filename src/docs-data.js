export const docOverview = {
  title: 'Venice API snapshot used by this client',
  items: [
    'Base URL: https://api.venice.ai/api/v1',
    'Authentication: Bearer token in the Authorization header',
    'The live spec is published at https://api.venice.ai/api/v1/swagger.yaml',
    'Venice sends permissive CORS headers, so a static browser client can call the API directly with no proxy',
    'Model capabilities are read from the live catalog rather than hard-coded here',
  ],
};

export const endpointGroups = [
  {
    title: 'Discovery',
    endpoints: [
      ['GET /models?type=all', 'The live catalog across text, image, inpaint, video, upscale, music, TTS, ASR and embedding models.'],
      ['GET /models/traits?type=text', 'Trait aliases such as default, most_intelligent, default_reasoning, default_vision, default_code.'],
      ['GET /models/compatibility_mapping', 'Resolves OpenAI-style aliases to current Venice model ids.'],
      ['GET /image/styles', 'Official image style presets.'],
      ['GET /api_keys/rate_limits', 'Per-model rate limits plus the account USD and DIEM balances.'],
    ],
  },
  {
    title: 'Chat',
    endpoints: [
      ['POST /chat/completions', 'OpenAI-compatible chat, extended with venice_parameters.'],
      ['venice_parameters.enable_web_search', "'on', 'off' or 'auto' — live web results injected into the answer."],
      ['venice_parameters.enable_web_scraping', 'Fetches and reads the linked pages via Firecrawl.'],
      ['venice_parameters.enable_web_citations', 'Returns sources; they arrive in the final stream chunk.'],
      ['venice_parameters.enable_x_search', 'Includes posts from X for models that support it.'],
      ['venice_parameters.strip_thinking_response', 'Removes inline <think> blocks from the answer text.'],
      ['venice_parameters.disable_thinking', 'Skips the reasoning pass entirely.'],
      ['venice_parameters.character_slug', 'Runs the completion as a public Venice character.'],
      ['reasoning_effort', "none, minimal, low, medium, high, xhigh or max."],
      ['stream_options.include_usage', 'Adds a final chunk carrying prompt and completion token counts.'],
    ],
  },
  {
    title: 'Image',
    endpoints: [
      ['POST /image/generate', 'Text to image. Supports variants, style presets, aspect ratio, quality and prompt enhancement.'],
      ['POST /image/edit', 'Prompt-guided edit of a single source image.'],
      ['POST /image/multi-edit', 'Combines several source images into one edit.'],
      ['POST /image/upscale', 'Upscales 2x or 4x, optionally enhancing while it works.'],
      ['POST /image/background-remove', 'Returns a transparent PNG.'],
    ],
  },
  {
    title: 'Video',
    endpoints: [
      ['POST /video/quote', 'Cost estimate from model, duration, resolution, aspect ratio and audio.'],
      ['POST /video/queue', 'Queues a job and returns model plus queue_id.'],
      ['POST /video/retrieve', 'JSON while the job is running, an MP4 body once it is done.'],
      ['POST /video/complete', 'Deletes the finished media server-side after you have downloaded it.'],
    ],
  },
  {
    title: 'Available but not surfaced in this client',
    endpoints: [
      ['POST /responses', 'OpenAI Responses API compatible endpoint.'],
      ['POST /embeddings', 'Text embeddings.'],
      ['POST /audio/speech, POST /audio/transcriptions', 'TTS and speech to text.'],
      ['POST /audio/queue, /audio/quote, /audio/retrieve', 'Music generation, same queue pattern as video.'],
      ['GET /characters', 'Public Venice characters usable via character_slug.'],
      ['POST /augment/search, POST /augment/scrape', 'Standalone web search and scraping.'],
      ['GET /billing/usage, /billing/balance', 'Usage and balance reporting (balance needs an admin key).'],
    ],
  },
];

export const errorCodes = [
  ['400', 'Invalid request parameters or malformed input.'],
  ['401', 'Missing or invalid API key.'],
  ['402', 'Insufficient USD or DIEM balance.'],
  ['403', 'Not authorised for this endpoint — some need an admin key.'],
  ['404', 'Media or entity not found, or already cleaned up.'],
  ['413', 'Payload too large. Easy to hit when sending base64 media from the browser.'],
  ['415', 'Unsupported content type.'],
  ['422', 'Content policy violation. Some endpoints return a suggested_prompt.'],
  ['429', 'Rate limit exceeded.'],
  ['500', 'Inference or server-side failure.'],
  ['503', 'Model at capacity; retry shortly.'],
];

export const responseHeaders = [
  ['CF-RAY', 'Correlation id to quote when contacting support.'],
  ['x-venice-is-blurred', 'Safe Venice blurred the generated image.'],
  ['x-venice-is-content-violation', 'The request tripped the content policy.'],
  ['x-venice-model-id / x-venice-model-name', 'Returned by some image edit endpoints.'],
  ['x-venice-model-deprecation-warning', 'The selected model is scheduled for removal.'],
  ['x-venice-model-deprecation-date', 'Sunset date for a deprecated model.'],
  ['x-venice-balance-usd / x-venice-balance-diem', 'Remaining balance after the call.'],
];

export const rateLimitTables = [
  {
    title: 'Text model tiers',
    columns: ['Tier', 'Requests/min', 'Tokens/min'],
    rows: [
      ['XS', '500', '2,000,000'],
      ['S', '150', '1,500,000'],
      ['M', '100', '1,500,000'],
      ['L', '60', '1,000,000'],
    ],
  },
  {
    title: 'Non-text limits',
    columns: ['Type', 'Requests/min'],
    rows: [
      ['Image', '60'],
      ['Audio', '120'],
      ['Embedding', '500'],
    ],
  },
];

export const implementationNotes = [
  'The API key lives in this browser only. Requests go straight from your device to api.venice.ai — there is no server in the middle and nothing to log.',
  'Image bytes are kept in IndexedDB rather than localStorage, so pasted screenshots survive a reload without blowing the 5 MB storage quota.',
  'Model capabilities drive the UI: web search and image attachment are disabled automatically for models that do not support them.',
  'Video cleanup stays manual — retrieve the file, confirm it, then call /video/complete.',
  'Uploads are sent as data URLs, so very large media hits the 413 limit sooner than it would through a proxy.',
];
