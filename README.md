# Venice API Studio

A static HTML/CSS/JavaScript front-end for Venice API with video generation as the main workflow, plus image generation/editing and chat.

## What it does
- Stores a Venice API key locally in the browser
- Loads the live Venice model catalog dynamically
- Quotes, queues, polls, previews, downloads, and manually cleans up video jobs
- Supports image generate, edit, multi-edit, upscale, and background removal
- Supports chat completions with a cleaner chat-style UI, image attachments, and expandable advanced Venice controls
- Includes local API documentation and a searchable live model browser
- Supports image paste from the clipboard anywhere the UI accepts image uploads

## Run locally
Because this is an ES-module SPA, serve it over local HTTP instead of opening `index.html` directly.

```bash
python3 -m http.server 8000
```

Then open:
- `http://localhost:8000`

## Files
- `index.html` — app shell
- `src/app.js` — UI and interaction logic
- `src/api.js` — Venice API client
- `src/state.js` — local persistence and utilities
- `src/docs-data.js` — embedded API summary/reference data
- `src/styles.css` — application styling
- `docs/` — local markdown documentation/spec snapshot

## Notes
- The API key is intentionally stored in `localStorage` because that was the requested UX.
- Media uploads are converted to data URLs in the browser to keep the app fully static.
- Very large uploads can hit API payload limits more easily than a proxy-backed architecture.
- Video cleanup is manual by default and uses `POST /video/complete`.
- The UI favors guided defaults first and tucks advanced overrides behind expandable sections.
- This v1 intentionally excludes characters, billing, and audio/TTS/transcription panels.
