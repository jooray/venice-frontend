# Venice Studio

An installable, chat-first front-end for the [Venice API](https://venice.ai). Static
HTML/CSS/ES modules, no build step, no backend — your API key stays in your browser and
requests go straight to `api.venice.ai`.

<!-- jooray-links:start -->
### More from me

**Related projects**

- [venice-image](https://github.com/jooray/venice-image): generate images with the Venice API from the command line
- [video-summarizer](https://github.com/jooray/video-summarizer): summarize video transcripts with the Venice API
- [hermes-venice-model-switcher](https://github.com/jooray/hermes-venice-model-switcher): DIEM-aware model switcher for Hermes Agent on Venice
- [venice-e2ee-proxy](https://github.com/jooray/venice-e2ee-proxy): local proxy adding end-to-end encryption to Venice requests
- [hermes-firewall](https://github.com/jooray/hermes-firewall): prompt-injection gate for Hermes Agent

**Full project showcase:** [Venice Tools in my project showcase](https://juraj.bednar.io/showcase/#AI-05), or [all my projects](https://juraj.bednar.io/showcase/).

I write about building things on [my blog](https://juraj.bednar.io/en/blog-en/). I also wrote a cypherpunk novel, [Tamers of Entropy](https://tamersofentropy.net/), and there is a [trailer](https://tamersofentropy.net/#trailer).
<!-- jooray-links:end -->

## What it does

- **Chat** — streaming completions with live web search, inline source citations, a
  collapsible reasoning panel, image attachments, and a searchable picker over every
  text model in the catalogue.
- **Agent** — a tool-using loop that runs entirely in your browser: it searches the web,
  reads pages, generates and edits images, and queues video, showing each step as it
  goes. Generated media plays inline with download buttons.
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

## Agent tools

The Agent tab hands the model a set of functions and executes the calls locally against
Venice's own endpoints — there is no agent backend.

| Tool | What it does |
| --- | --- |
| `web_search` | Live web results via `/augment/search` |
| `fetch_url` | Reads a page as Markdown via `/augment/scrape` |
| `generate_image` | Text to image, shown inline with a download button |
| `edit_image` | Edits the most recent image in the conversation |
| `upscale_image` | 2x or 4x upscale of the most recent image |
| `generate_video` | Queues a clip and plays it inline once it renders |
| `list_models` | Reads the loaded catalogue; costs nothing |

The agent needs a model that supports function calling — 95 of the 105 text models do,
and one is selected automatically.

## Files

| Path | Purpose |
| --- | --- |
| `index.html` | App shell and PWA metadata |
| `src/app.js` | Shell, sidebar, routing, catalogue loading |
| `src/chat.js` | Chat and Agent views — streaming, tool loop, composer, model picker |
| `src/tools.js` | Agent tool schemas and their in-browser executors |
| `src/studio.js` | Image, video, models, docs and settings views |
| `src/api.js` | Venice API client |
| `src/state.js` | Persisted state and helpers |
| `src/blobstore.js` | IndexedDB stores for image bytes and agent tool trails |
| `src/catalog.js` | Live model catalogue helpers |
| `src/markdown.js` | Streaming-safe Markdown renderer |
| `src/pwa.js` | Service worker registration and update checks |
| `sw.js` | Service worker |

## Notes

- The key is stored in `localStorage` by design; turn that off in Settings if you would
  rather re-enter it each session.
- Image bytes and agent tool trails live in IndexedDB, so pasted screenshots and long
  research sessions survive a reload without filling the localStorage quota.
- Web search and image attachment are disabled automatically for models that do not
  advertise support.
- Uploads are sent as data URLs, so very large media can hit the API's payload limit.
- Characters, audio/TTS, embeddings and billing endpoints exist in the API but are not
  surfaced in this UI.
