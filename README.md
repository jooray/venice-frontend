# Venice Studio

An installable, chat-first front-end for the [Venice API](https://venice.ai). Static
HTML/CSS/ES modules, no build step, no backend — your API key stays in your browser and
requests go straight to `api.venice.ai`.

## What it does

- **Chat** — streaming completions with live web search, inline source citations, a
  collapsible reasoning panel, image attachments, and a searchable picker over every
  text model in the catalogue.
- **Image** — generate, edit, multi-edit, upscale, remove background.
- **Video** — quote, queue, poll, preview, download, clean up.
- **Models** — browse the live catalogue with capabilities and pricing.
- **API** — a local summary of the endpoints this client uses.

## Defaults

The app opens on Chat with the sidebar collapsed, restores the last model you used, and
has web search and web scraping on. Enter sends, Shift+Enter adds a newline. Everything
else lives behind the sliders button in the composer.

## Run locally

It is an ES-module app, so serve it over HTTP rather than opening `index.html` directly:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` and paste your key into Settings.

## PWA

Installable and offline-capable. `sw.js` caches network-first and keys its cache on a
build id, so a deploy always wins over the cache. The app polls `version.json` and shows
a Refresh pill when a new build appears — you never need to hard-refresh. Serve `sw.js`,
`index.html` and `version.json` with `Cache-Control: no-cache`.

## Files

| Path | Purpose |
| --- | --- |
| `index.html` | App shell and PWA metadata |
| `src/app.js` | Shell, sidebar, routing, catalogue loading |
| `src/chat.js` | Chat view — streaming, composer, model picker |
| `src/studio.js` | Image, video, models, docs and settings views |
| `src/api.js` | Venice API client |
| `src/state.js` | Persisted state and helpers |
| `src/blobstore.js` | IndexedDB store for image bytes |
| `src/catalog.js` | Live model catalogue helpers |
| `src/markdown.js` | Streaming-safe Markdown renderer |
| `src/pwa.js` | Service worker registration and update checks |
| `sw.js` | Service worker |

## Notes

- The key is stored in `localStorage` by design; turn that off in Settings if you would
  rather re-enter it each session.
- Image bytes live in IndexedDB, so pasted screenshots survive a reload without filling
  the localStorage quota.
- Web search and image attachment are disabled automatically for models that do not
  advertise support.
- Uploads are sent as data URLs, so very large media can hit the API's payload limit.
- Characters, audio/TTS, embeddings and billing endpoints exist in the API but are not
  surfaced in this UI.
