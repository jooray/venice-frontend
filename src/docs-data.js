export const docOverview = {
  title: 'Venice API snapshot used by this front-end',
  items: [
    'OpenAPI version: 3.0.0',
    'Observed Venice spec version: 20260310.220643',
    'Base URL: https://api.venice.ai/api/v1',
    'Authentication: Bearer token in the Authorization header',
    'Browser use is viable because the API exposes permissive CORS headers for direct fetch() calls',
  ],
};

export const endpointGroups = [
  {
    title: 'Discovery and dynamic configuration',
    endpoints: [
      ['GET /models?type=all', 'Load the live model catalog across text, image, video, inpaint, upscale, music, TTS, ASR, and embeddings-compatible types.'],
      ['GET /models/traits?type=text', 'Load trait aliases like default, fastest, and default_reasoning.'],
      ['GET /models/compatibility_mapping', 'Resolve friendly and compatibility aliases to current Venice model IDs.'],
      ['GET /image/styles', 'Load official image style presets dynamically.'],
    ],
  },
  {
    title: 'Video generation workflow',
    endpoints: [
      ['POST /video/quote', 'Estimate cost from model, duration, resolution, aspect ratio, and audio settings.'],
      ['POST /video/queue', 'Queue a text-to-video or image-to-video request. Successful responses return model and queue_id.'],
      ['POST /video/retrieve', 'Poll a queued job. Returns PROCESSING JSON while running, or an MP4 blob when complete.'],
      ['POST /video/complete', 'Delete finished media manually after successful retrieval.'],
    ],
  },
  {
    title: 'Image workflow',
    endpoints: [
      ['POST /image/generate', 'Generate one or more images from text. JSON responses include data URLs or base64 image payloads.'],
      ['POST /image/edit', 'Edit an image with prompt-guided inpainting.'],
      ['POST /image/multi-edit', 'Composite up to three layered images into one edit job.'],
      ['POST /image/upscale', 'Upscale and optionally enhance an image.'],
      ['POST /image/background-remove', 'Remove image background and return a transparent PNG.'],
    ],
  },
  {
    title: 'Chat workflow',
    endpoints: [
      ['POST /chat/completions', 'OpenAI-compatible chat endpoint with Venice-specific venice_parameters for search, system prompts, and thinking control.'],
    ],
  },
];

export const errorCodes = [
  ['400', 'Invalid request parameters or malformed inputs.'],
  ['401', 'Authentication failed or missing/invalid API key.'],
  ['402', 'Insufficient USD or Diem balance for image/video/transcription requests.'],
  ['403', 'Unauthorized access for restricted endpoints.'],
  ['404', 'Requested media or entity cannot be found or was already cleaned up.'],
  ['413', 'Payload too large. Common risk with base64 media uploads.'],
  ['415', 'Unsupported or incorrect content type.'],
  ['422', 'Content policy violation; some endpoints can return a suggested_prompt.'],
  ['429', 'Rate limit exceeded.'],
  ['500', 'Inference or server-side processing failed.'],
  ['503', 'Model at capacity; retry later.'],
];

export const responseHeaders = [
  ['CF-RAY', 'Useful support/debug correlation ID called out in Venice docs.'],
  ['x-venice-is-blurred', 'Image generation flag indicating Safe Venice blurred the result.'],
  ['x-venice-is-content-violation', 'Image/edit endpoint flag for content-policy rejection scenarios.'],
  ['x-venice-model-id', 'Returned on some image edit endpoints.'],
  ['x-venice-model-name', 'Returned on some image edit endpoints.'],
  ['x-venice-model-deprecation-warning', 'Warning when a selected model is scheduled for deprecation.'],
  ['x-venice-model-deprecation-date', 'Sunset date for deprecated models.'],
  ['x-venice-balance-usd / x-venice-balance-diem', 'Mentioned in docs as unique Venice balance-tracking headers.'],
];

export const rateLimitTables = [
  {
    title: 'Text model request/token tiers',
    columns: ['Tier', 'Requests/min', 'Tokens/min'],
    rows: [
      ['XS', '500', '2,000,000'],
      ['S', '150', '1,500,000'],
      ['M', '100', '1,500,000'],
      ['L', '60', '1,000,000'],
    ],
  },
  {
    title: 'Non-text request limits',
    columns: ['Type', 'Requests/min'],
    rows: [
      ['Image', '60'],
      ['Audio', '120'],
      ['Embedding', '500'],
    ],
  },
];

export const implementationNotes = [
  'This app intentionally stores API key, preferences, and local history in browser localStorage because that was the chosen UX tradeoff.',
  'Live model capabilities are loaded dynamically rather than hard-coded, so new Venice models and changing constraints appear without redeploying the UI.',
  'Video cleanup is manual by default: retrieve first, confirm the asset, then call /video/complete explicitly.',
  'Large uploads are converted to data URLs in-browser for a static-only architecture. Very large media can hit 413 payload-size limits sooner than a proxy-backed app would.',
  'Billing, characters, audio/TTS/transcription, and admin-only panels are intentionally omitted from v1 UI scope per the agreed implementation choices.',
];
