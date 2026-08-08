# AGENTS.md

## Project Snapshot
- Venice Studio: a static, installable (PWA) front-end for the Venice API.
- Stack: plain ES modules, no build step, no dependencies, no backend. Served as files.
- Primary workflow is **chat**. Image, video, models and docs are secondary workspaces.
- The app talks directly to `https://api.venice.ai/api/v1` with a bearer key from
  `localStorage`.

## Architecture
- `src/app.js` owns the shell: sidebar (nav + chat history), routing, catalogue loading,
  toasts, and PWA wiring. It mounts two panes and shows one at a time.
- `src/chat.js` is a long-lived view. It renders its DOM once and patches it — the
  transcript uses keyed reconciliation over message ids, and streaming only rewrites the
  active assistant bubble. **Do not switch this to full innerHTML re-render**: it would
  drop composer focus, caret position and scroll on every token.
- `src/chat.js` serves both the Chat and Agent tabs via a `mode` option; the agent adds
  a tool loop on top of the same transcript, composer and model picker.
- `src/tools.js` holds the agent tool schemas and their executors. Tool results carry
  `{text, summary, imageRefs?, sources?, videoJob?}` — `text` goes back to the model,
  the rest is for the UI.
- `src/studio.js` is the opposite: form-heavy views that re-render wholesale, which is
  fine because they are not touched during streaming.
- `src/state.js` persists to `localStorage` under `venice_studio_v2` and migrates the
  old `venice_frontend_state_v1` key. It strips data URLs before writing and sheds old
  chats on quota errors.
- `src/blobstore.js` keeps two IndexedDB stores (DB version 2): `images` for image
  bytes and `trails` for agent tool trails. localStorage only ever holds ids and flags.

## Venice API facts worth remembering
- Assistant text arrives in `delta.content`; chain-of-thought arrives separately in
  `delta.reasoning_content`.
- The stream ends with a choices-less chunk carrying
  `venice_parameters.web_search_citations`, then a usage chunk (needs
  `stream_options.include_usage`).
- Answers reference sources with markers like `^1,2,5` (sometimes closed: `^1,2,5^`).
  `linkCitationMarkers` in `chat.js` turns those into links once citations land.
- `enable_web_search` takes `'on' | 'off' | 'auto'` — a string, not a boolean.
- Search and vision flags are only sent when `model_spec.capabilities` advertises
  support; sending them otherwise gets the request rejected.
- `/api_keys/rate_limits` returns account balances and works with a normal inference
  key. `/billing/balance` needs an admin key and will 403.

## PWA update contract
- `version.json` holds the build id; `sw.js` embeds the same id in its cache name.
- `deploy.sh` (gitignored) stamps both before rsync. A deploy that skips the stamp
  leaves clients on the old cached build.
- The service worker is network-first, so the cache is a fallback and never shadows a
  fresh deploy.

## Agent loop
- Rounds are capped at `MAX_TOOL_ROUNDS` (8) and tool text fed back is capped at
  `MAX_TOOL_TEXT` (6000 chars) so a long scrape cannot eat the context window.
- The exact API trail (assistant `tool_calls` + `role: 'tool'` results) goes to the
  IndexedDB `trails` store keyed by message id; the message keeps only `hasTrail`.
  It is replayed verbatim on later turns — reconstructing it from rendered text would
  break multi-turn tool use.
- `trailCache` mirrors trails in memory because `buildApiMessages` is synchronous.
  `hydrateMedia()` fills it when a session is opened, so anything that sends a turn
  must hydrate first. The legacy inline `apiTrail` field is still read and is migrated
  into IndexedDB once at boot.
- Tool-call arguments can stream split across chunks; accumulate by `index`.
- `generate_video` returns immediately and the UI polls the queue, so a three-minute
  render never blocks the loop.

## Gotchas already hit
- Component `display` rules beat the UA `[hidden]` rule; `styles.css` restates
  `[hidden] { display: none !important }`. Removing it makes hidden elements reappear.
- On mobile the sidebar is `position: fixed`, so it leaves the grid — the mobile media
  query must give `.main` the only column or it collapses to zero width.
- Popovers must be populated **before** being measured and positioned, or they are
  placed against an empty box and hang off-screen.
- `hydrateMedia()` clears the message node map after loading bytes, because user bubbles
  are built once and would otherwise keep empty `<img>` slots after a reload.
- Generated images must go to IndexedDB, not `blob:` URLs on the run: `sanitizeForStorage`
  strips `blob:` before writing, which previously left broken previews and dead Download
  buttons after a reload. Runs store `imageRefs` only.
- `navigate()` has to call `renderChatList()` — Chat and Agent keep separate histories
  and the sidebar would otherwise show the previous tab's sessions.

## Verified
- Live streaming chat with web search and citations, against the real API.
- Vision: attach an image, get a correct answer back.
- Reload persistence: model, chat history and attached images all survive.
- PWA: service worker activates, update check flips the Refresh pill.
- Desktop and mobile layouts, all six views, no console errors.

## Operating Notes
- Serve with `python3 -m http.server 8000`.
- `$VENICE_API_KEY` is available in the shell for `curl` checks.
- The live spec is at `https://api.venice.ai/api/v1/swagger.yaml` (~577 KB) — parse it
  rather than guessing parameter names.
- `CLAUDE.md` and `deploy.sh` are gitignored and hold the deployment target.
