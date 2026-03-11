# Venice API Studio Specification

## Product goal
Build a static browser application that reproduces the core Venice workflow for API-key users, with video generation as the primary focus and image/chat as first-class secondary workspaces.

## Chosen implementation shape
- Static SPA using HTML, CSS, and vanilla JavaScript modules.
- Direct browser-to-Venice API calls using a bearer API key stored in localStorage.
- Dynamic model and capability loading from live Venice endpoints.
- Local history for video jobs, image runs, and chat sessions.
- Venice-like dark workspace UI with guided defaults for common tasks and advanced controls hidden behind expandable power-user panels.

## Included v1 workspaces
- Video: quote, queue, poll, preview when complete, download, manual cleanup, with type-first model selection and capability-driven forms.
- Image: generate, edit, multi-edit, upscale, background-remove, with simpler default layouts and expandable advanced controls.
- Chat: model picker, turn-based response view, image attachments, optional image URL modal, and advanced Venice controls hidden by default.
- Clipboard-paste image inputs should behave like uploads in chat and image-based workflows where an image source is accepted.
- Models: searchable live model browser.
- Docs: embedded API notes, error handling, rate limits, and implementation caveats.
- Settings: API key storage, catalog refresh, export/reset local state.

## Explicitly excluded from v1
- Characters panel
- Billing panel
- Audio/TTS/transcription UI
- Backend proxy or secret vault
- Full official Venice account-management flows

## Important behavior choices
- API key persistence uses localStorage.
- Video job cleanup is manual rather than automatic.
- Media uploads are converted to data URLs client-side to keep the app fully static.
- Model lists and capabilities come from `/models?type=all`, `/models/traits`, `/models/compatibility_mapping`, and `/image/styles`.
- Chat defaults favor cleaner output by sending `venice_parameters.strip_thinking_response = true` unless the user disables it.
- The default UI should prioritize the most common path first, while keeping raw overrides and secondary controls available in collapsible sections for power users.
