# AGENTS.md

## Project Snapshot
- Project name: Venice API Studio.
- Stack: static SPA with `index.html`, `src/app.js`, `src/styles.css`, `src/api.js`, `src/state.js`, `src/docs-data.js`.
- Runtime model: browser-only ES modules, no backend, direct Venice API calls with a bearer key stored in localStorage.
- Primary workflow: video generation. Secondary workspaces: image generation/editing, chat, model browser, local docs, settings.

## Specification And README Findings
- `README.md` and `docs/specification.md` agree on the v1 scope: video quote/queue/retrieve/complete, image generate/edit/multi-edit/upscale/background remove, chat completions, model browser, docs, settings.
- Explicitly excluded in v1: characters, billing, audio/TTS/transcription UI, backend proxy/secret vault, account management flows.
- `docs/api-overview.md` confirms the main endpoints and Venice-specific chat parameters under `venice_parameters`.
- Important product choices already encoded in the app: local API key storage, manual video cleanup, browser-side media-to-data-URL conversion, dynamic live catalog loading.

## What Was Already Implemented
- Live catalog loading from `/models`, `/models/traits`, `/models/compatibility_mapping`, and `/image/styles`.
- Video workspace with quote, queue, polling, preview, download, cleanup, and local history.
- Image workspace with generate, edit, multi-edit, upscale, background removal, previews, downloads, and local history.
- Chat workspace with text prompt support, Venice-specific toggles, response history, and response inspector.
- Models workspace with filtering and text search.
- Docs workspace backed by `src/docs-data.js`.
- Settings workspace for persistence, export, reset, and catalog refresh.

## What I Continued
- Added chat image upload attachments in addition to pasted image URLs/data URLs.
- Added input/state synchronization so video and image form defaults update when the selected model changes.
- Added lightweight validation guards before calling video, image, and chat endpoints, to prevent avoidable bad requests.
- Added a compact video capability summary panel so the selected model's expected inputs are clearer.
- Wired the "Prefer stripped thinking by default" setting to the active chat form toggle.

## Files Changed In This Pass
- `src/app.js`: validation, model-sync helpers, chat attachment uploads/removal, video capability summary, settings-to-chat sync.
- `src/state.js`: chat attachment arrays added to persisted form state.
- `src/styles.css`: compact media grid styling for chat attachments.

## Verified
- Read the local docs and implementation to reconstruct project state.
- Confirmed live Venice catalog access with `$VENICE_API_KEY`.
- Confirmed a basic chat completion works against the live API.
- Checked that `src/app.js` still imports successfully in Node module mode.

## Known Limitations / Likely Next Work
- No automated test suite or package manifest is present in this repo.
- Chat history stores responses, but there is no multi-turn conversation builder yet; each run is a single completion request.
- The docs snapshot is embedded static data and may need occasional manual refresh.
- Large uploaded media is still subject to payload-size limits because everything is sent from the browser as data URLs.

## Operating Notes For Future Agents
- Serve locally with `python3 -m http.server 8000` and open `http://localhost:8000`.
- Use `$VENICE_API_KEY` for direct API checks with `curl` when validating live behavior.
- Be careful not to remove unrelated local changes if the workspace becomes dirty later.
- This directory currently does not appear to be a git repository, so commit-oriented workflows may not apply unless the project is reattached to git metadata.
