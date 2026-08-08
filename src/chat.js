import { formatApiError } from './api.js';
import { createId, fileToDataUrl, truncate } from './state.js';
import { getImages, putImage, deleteImages } from './blobstore.js';
import { renderMarkdown, escapeHtml } from './markdown.js';
import { catalog, modelName, capabilities, rankedTextModels, contextLabel, priceLabel, traitLabelsFor } from './catalog.js';

const ICONS = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h10M18 18h2"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="16" cy="18" r="2"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 2.5 15.3 0 18M12 3c-2.5 2.7-2.5 15.3 0 18"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg>',
};

// Bytes for attachments and history images, so a re-render never hits IndexedDB.
const mediaCache = new Map();

export function createChatView(ctx) {
  const { state, api, save, setStatus } = ctx;

  let root = null;
  const refs = {};
  const messageNodes = new Map();
  let renderedSessionId = null;
  let stickToBottom = true;
  let abortController = null;
  let streaming = false;
  let pendingFrame = null;

  function chatState() {
    return state.chat;
  }

  function activeSession() {
    return state.history.chats.find((entry) => entry.id === state.ui.activeChatId) || null;
  }

  /* ---------------------------------------------------------------- shell */

  function mount(container) {
    root = container;
    root.innerHTML = `
      <div class="chat-view">
        <div class="chat-scroll" data-ref="scroll">
          <div class="chat-thread" data-ref="thread"></div>
        </div>
        <div class="composer-dock" data-ref="dock">
          <div class="composer-inner">
            <div class="greeting" data-ref="greeting">
              <h1>What can I help with?</h1>
              <p>Private inference through the Venice API. Nothing is logged on their side.</p>
            </div>
            <div class="composer" data-ref="composer">
              <div class="attachments" data-ref="attachments" hidden></div>
              <textarea
                class="composer-input"
                data-ref="input"
                rows="1"
                placeholder="Ask Venice anything…"
                spellcheck="true"
              ></textarea>
              <div class="composer-bar">
                <div class="composer-bar-left">
                  <button class="icon-btn" data-ref="attachBtn" type="button" title="Attach images" aria-label="Attach images">${ICONS.plus}</button>
                  <input type="file" accept="image/*" multiple hidden data-ref="fileInput" />
                  <button class="icon-btn" data-ref="settingsBtn" type="button" title="Chat settings" aria-label="Chat settings">${ICONS.sliders}</button>
                  <button class="icon-btn" data-ref="searchBtn" type="button" title="Web search" aria-label="Toggle web search">${ICONS.globe}</button>
                  <button class="model-btn" data-ref="modelBtn" type="button">
                    <span data-ref="modelLabel">Select a model</span>
                    <span class="chev">${ICONS.chevron}</span>
                  </button>
                </div>
                <div class="composer-bar-right">
                  <button class="send-btn" data-ref="sendBtn" type="button" aria-label="Send">${ICONS.send}</button>
                </div>
              </div>
            </div>
            <div class="composer-note" data-ref="note"></div>
          </div>
        </div>
      </div>
      <div class="popover model-popover" data-ref="modelPopover" hidden>
        <div class="popover-search">
          <input type="text" data-ref="modelSearch" placeholder="Search models…" />
        </div>
        <div class="popover-list" data-ref="modelList"></div>
      </div>
      <div class="popover settings-popover" data-ref="settingsPopover" hidden></div>
    `;

    root.querySelectorAll('[data-ref]').forEach((node) => {
      refs[node.dataset.ref] = node;
    });

    wireComposer();
    wireModelPicker();
    wireSettings();
    update();
  }

  /* ------------------------------------------------------------- composer */

  function autoGrow() {
    const input = refs.input;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 260)}px`;
  }

  function wireComposer() {
    refs.input.addEventListener('input', () => {
      chatState().draft = refs.input.value;
      autoGrow();
      updateSendState();
      save();
    });

    refs.input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      // Enter sends, Shift+Enter (and IME composition) inserts a newline.
      if (event.shiftKey || event.isComposing) return;
      if (!state.settings.sendOnEnter) return;
      event.preventDefault();
      send();
    });

    refs.input.addEventListener('paste', async (event) => {
      const items = Array.from(event.clipboardData?.items || []).filter((item) => item.type?.startsWith('image/'));
      if (!items.length) return;
      event.preventDefault();
      for (const item of items) {
        const file = item.getAsFile();
        if (file) await addAttachment(file);
      }
      renderAttachments();
    });

    refs.attachBtn.addEventListener('click', () => refs.fileInput.click());
    refs.fileInput.addEventListener('change', async (event) => {
      for (const file of Array.from(event.target.files || [])) await addAttachment(file);
      event.target.value = '';
      renderAttachments();
    });

    refs.searchBtn.addEventListener('click', () => {
      chatState().webSearch = !chatState().webSearch;
      save();
      updateComposerChrome();
    });

    refs.sendBtn.addEventListener('click', () => (streaming ? stop() : send()));

    // Drag and drop images anywhere over the composer.
    const dock = refs.dock;
    dock.addEventListener('dragover', (event) => {
      event.preventDefault();
      dock.classList.add('dropping');
    });
    dock.addEventListener('dragleave', () => dock.classList.remove('dropping'));
    dock.addEventListener('drop', async (event) => {
      event.preventDefault();
      dock.classList.remove('dropping');
      const files = Array.from(event.dataTransfer?.files || []).filter((file) => file.type.startsWith('image/'));
      for (const file of files) await addAttachment(file);
      renderAttachments();
    });

    refs.scroll.addEventListener('scroll', () => {
      const { scrollTop, scrollHeight, clientHeight } = refs.scroll;
      stickToBottom = scrollHeight - scrollTop - clientHeight < 80;
    });
  }

  async function addAttachment(file) {
    const dataUrl = await fileToDataUrl(file);
    const id = createId('img');
    mediaCache.set(id, dataUrl);
    await putImage(id, dataUrl);
    chatState().attachments.push({ id, name: file.name || 'pasted image' });
    save();
  }

  function renderAttachments() {
    const items = chatState().attachments || [];
    refs.attachments.hidden = items.length === 0;
    refs.attachments.innerHTML = items
      .map(
        (item, index) => `
          <div class="attachment">
            <img src="${mediaCache.get(item.id) || ''}" alt="${escapeHtml(item.name)}" />
            <button type="button" class="attachment-remove" data-index="${index}" aria-label="Remove attachment">×</button>
          </div>`
      )
      .join('');

    refs.attachments.querySelectorAll('.attachment-remove').forEach((button) => {
      button.addEventListener('click', () => {
        const [removed] = chatState().attachments.splice(Number(button.dataset.index), 1);
        if (removed) deleteImages([removed.id]);
        save();
        renderAttachments();
        updateSendState();
      });
    });
    updateSendState();
  }

  function updateSendState() {
    const hasText = Boolean(refs.input.value.trim());
    const hasImages = (chatState().attachments || []).length > 0;
    refs.sendBtn.disabled = !streaming && !(hasText || hasImages);
    refs.sendBtn.innerHTML = streaming ? ICONS.stop : ICONS.send;
    refs.sendBtn.classList.toggle('stopping', streaming);
    refs.sendBtn.setAttribute('aria-label', streaming ? 'Stop' : 'Send');
  }

  function updateComposerChrome() {
    const model = chatState().model;
    const caps = capabilities(model);
    refs.modelLabel.textContent = modelName(model);

    const searchable = caps.supportsWebSearch !== false;
    refs.searchBtn.classList.toggle('active', Boolean(chatState().webSearch && searchable));
    refs.searchBtn.disabled = !searchable;
    refs.searchBtn.title = searchable
      ? `Web search ${chatState().webSearch ? 'on' : 'off'}`
      : 'This model does not support web search';

    const visionOk = caps.supportsVision !== false;
    refs.attachBtn.disabled = !visionOk;
    refs.attachBtn.title = visionOk ? 'Attach images' : 'This model does not accept images';

    refs.note.textContent = state.apiKey
      ? ''
      : 'Add your Venice API key in Settings to start chatting.';
    refs.note.hidden = Boolean(state.apiKey);
  }

  /* --------------------------------------------------------- model picker */

  function wireModelPicker() {
    refs.modelBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = !refs.modelPopover.hidden;
      closePopovers();
      if (!open) openModelPicker();
    });

    refs.modelSearch.addEventListener('input', () => renderModelList(refs.modelSearch.value));
    refs.modelSearch.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') return closePopovers();
      if (event.key !== 'Enter') return;
      const first = refs.modelList.querySelector('.model-option');
      if (first) selectModel(first.dataset.id);
    });
  }

  function openModelPicker() {
    refs.modelPopover.hidden = false;
    refs.modelSearch.value = '';
    // Fill the list before measuring, otherwise the popover is positioned
    // against an empty box and ends up hanging off the bottom of the screen.
    renderModelList('');
    positionPopover(refs.modelPopover, refs.modelBtn);
    refs.modelSearch.focus();
  }

  function renderModelList(query) {
    const needle = query.trim().toLowerCase();
    const models = rankedTextModels().filter((model) => {
      if (!needle) return true;
      const haystack = `${model.id} ${model.model_spec?.name || ''} ${traitLabelsFor(model.id).join(' ')}`.toLowerCase();
      return haystack.includes(needle);
    });

    if (!models.length) {
      refs.modelList.innerHTML = `<div class="popover-empty">${
        catalog.models.length ? 'No models match.' : 'Load the catalog first — add an API key in Settings.'
      }</div>`;
      return;
    }

    refs.modelList.innerHTML = models
      .map((model) => {
        const caps = model.model_spec?.capabilities || {};
        const chips = [
          caps.supportsVision ? 'vision' : '',
          caps.supportsReasoning ? 'reasoning' : '',
          caps.supportsWebSearch ? 'web' : '',
          caps.supportsFunctionCalling ? 'tools' : '',
        ].filter(Boolean);
        const traits = traitLabelsFor(model.id);
        return `
          <button class="model-option ${model.id === chatState().model ? 'selected' : ''}" data-id="${escapeHtml(model.id)}" type="button">
            <span class="model-option-head">
              <span class="model-option-name">${escapeHtml(model.model_spec?.name || model.id)}</span>
              ${traits.length ? `<span class="trait-tag">${escapeHtml(traits[0])}</span>` : ''}
            </span>
            <span class="model-option-meta">
              ${chips.map((chip) => `<span class="cap-chip">${chip}</span>`).join('')}
              <span class="model-option-spacer"></span>
              <span class="muted">${escapeHtml(contextLabel(model))}</span>
              <span class="muted">${escapeHtml(priceLabel(model))}</span>
            </span>
          </button>`;
      })
      .join('');

    refs.modelList.querySelectorAll('.model-option').forEach((option) => {
      option.addEventListener('click', () => selectModel(option.dataset.id));
    });
  }

  function selectModel(id) {
    chatState().model = id;
    const session = activeSession();
    if (session && !session.messages.length) session.model = id;
    save();
    closePopovers();
    updateComposerChrome();
  }

  /* ------------------------------------------------------------- settings */

  function wireSettings() {
    refs.settingsBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = !refs.settingsPopover.hidden;
      closePopovers();
      if (!open) openSettings();
    });
  }

  function openSettings() {
    const chat = chatState();
    refs.settingsPopover.innerHTML = `
      <div class="settings-body">
        <label class="field">
          <span>System prompt</span>
          <textarea data-key="systemPrompt" rows="3" placeholder="Optional. Sets the assistant's behaviour for this conversation.">${escapeHtml(chat.systemPrompt)}</textarea>
        </label>
        <div class="toggle-list">
          ${toggleRow('webScraping', 'Web scraping', 'Fetch and read linked pages')}
          ${toggleRow('webCitations', 'Web citations', 'Show sources under answers')}
          ${toggleRow('xSearch', 'X / Twitter search', 'Include posts from X')}
          ${toggleRow('veniceSystemPrompt', 'Venice system prompt', 'Keep Venice defaults on top of yours')}
          ${toggleRow('stripThinking', 'Strip thinking from answer', 'Reasoning still shows in its own block')}
          ${toggleRow('disableThinking', 'Disable thinking', 'Faster, no reasoning pass')}
        </div>
        <div class="settings-grid">
          <label class="field"><span>Temperature</span><input data-key="temperature" value="${escapeHtml(chat.temperature)}" placeholder="model default" /></label>
          <label class="field"><span>Top P</span><input data-key="topP" value="${escapeHtml(chat.topP)}" placeholder="model default" /></label>
          <label class="field"><span>Seed</span><input data-key="seed" value="${escapeHtml(chat.seed)}" placeholder="random" /></label>
          <label class="field"><span>Max tokens</span><input data-key="maxCompletionTokens" value="${escapeHtml(chat.maxCompletionTokens)}" placeholder="model default" /></label>
          <label class="field">
            <span>Reasoning effort</span>
            <select data-key="reasoningEffort">
              ${['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
                .map((value) => `<option value="${value}" ${chat.reasoningEffort === value ? 'selected' : ''}>${value || 'default'}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <details class="raw-json">
          <summary>Raw JSON merge</summary>
          <textarea data-key="rawJson" rows="3" placeholder='{"top_k": 40}'>${escapeHtml(chat.rawJson)}</textarea>
        </details>
      </div>
    `;
    refs.settingsPopover.hidden = false;
    positionPopover(refs.settingsPopover, refs.settingsBtn);

    refs.settingsPopover.querySelectorAll('[data-key]').forEach((node) => {
      const key = node.dataset.key;
      const eventName = node.type === 'checkbox' ? 'change' : 'input';
      node.addEventListener(eventName, () => {
        chatState()[key] = node.type === 'checkbox' ? node.checked : node.value;
        save();
        updateComposerChrome();
      });
    });
  }

  function toggleRow(key, label, description) {
    return `
      <label class="toggle-row">
        <input type="checkbox" data-key="${key}" ${chatState()[key] ? 'checked' : ''} />
        <span class="toggle-copy"><strong>${label}</strong><em>${description}</em></span>
      </label>`;
  }

  function positionPopover(popover, anchor) {
    const rect = anchor.getBoundingClientRect();
    popover.style.visibility = 'hidden';
    popover.hidden = false;
    const height = popover.offsetHeight;
    const width = popover.offsetWidth;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    // Popovers sit above the composer, flipping below only when there is no room.
    const top = rect.top - height - 10 > 12 ? rect.top - height - 10 : rect.bottom + 10;
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
    popover.style.visibility = '';
  }

  function closePopovers() {
    refs.modelPopover.hidden = true;
    refs.settingsPopover.hidden = true;
  }

  /* ----------------------------------------------------------- transcript */

  function messageMarkup(message) {
    if (message.role === 'user') {
      const images = (message.imageRefs || [])
        .map((id) => mediaCache.get(id))
        .filter(Boolean)
        .map((src) => `<img src="${src}" alt="Attached image" />`)
        .join('');
      return `
        <div class="bubble user">
          ${images ? `<div class="bubble-images">${images}</div>` : ''}
          ${message.text ? `<div class="bubble-text">${escapeHtml(message.text)}</div>` : ''}
        </div>`;
    }

    return `
      <div class="assistant-message">
        <div class="thinking" data-part="thinking" hidden></div>
        <div class="answer markdown" data-part="answer"></div>
        <div class="citations" data-part="citations" hidden></div>
        <div class="message-footer" data-part="footer"></div>
      </div>`;
  }

  function renderThinking(node, message) {
    const has = Boolean(message.reasoning?.trim());
    node.hidden = !has || !state.settings.showThinking;
    if (!has) return;
    const open = message.streaming && !message.content;
    node.innerHTML = `
      <details class="thinking-box" ${open ? 'open' : ''}>
        <summary>${message.streaming && !message.content ? 'Thinking…' : 'Thought process'}</summary>
        <div class="thinking-body">${escapeHtml(message.reasoning)}</div>
      </details>`;
  }

  function renderCitations(node, message) {
    const citations = message.citations || [];
    node.hidden = citations.length === 0;
    if (!citations.length) return;
    node.innerHTML = `
      <details class="citations-box">
        <summary>${citations.length} source${citations.length === 1 ? '' : 's'}</summary>
        <ol class="citation-list">
          ${citations
            .map((citation) => {
              let host = '';
              try {
                host = new URL(citation.url).hostname.replace(/^www\./, '');
              } catch {
                host = '';
              }
              return `<li><a href="${escapeHtml(citation.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(
                citation.title || citation.url
              )}</a>${host ? `<span class="citation-host">${escapeHtml(host)}</span>` : ''}</li>`;
            })
            .join('')}
        </ol>
      </details>`;
  }

  function renderFooter(node, message) {
    if (message.streaming) {
      node.innerHTML = '';
      return;
    }
    const bits = [];
    if (message.model) bits.push(escapeHtml(modelName(message.model)));
    if (message.usage?.total_tokens) bits.push(`${message.usage.total_tokens.toLocaleString()} tokens`);
    if (message.finishReason && message.finishReason !== 'stop') {
      bits.push(`finish: ${escapeHtml(message.finishReason)}`);
    }
    node.innerHTML = `
      <div class="message-meta">${bits.join(' · ')}</div>
      <div class="message-actions">
        <button class="ghost-btn" data-act="copy" title="Copy answer">${ICONS.copy}</button>
        <button class="ghost-btn" data-act="retry" title="Regenerate">${ICONS.retry}</button>
      </div>`;

    node.querySelector('[data-act="copy"]')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(message.content || '');
      setStatus('success', 'Answer copied.');
    });
    node.querySelector('[data-act="retry"]')?.addEventListener('click', () => regenerate(message.id));
  }

  /**
   * Web search answers carry markers like `^1,2,5`. Once the citations arrive
   * in the closing chunk, those become real links to the sources.
   */
  function linkCitationMarkers(html, citations) {
    if (!citations?.length) return html;
    // Odd-indexed parts are code spans, which must be left untouched.
    return html
      .split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/g)
      .map((part, index) => {
        if (index % 2 === 1) return part;
        // Venice writes markers as ^1,2,5 and sometimes closes them: ^1,2,5^
        return part.replace(/\^(\d+(?:\s*,\s*\d+)*)\^?/g, (match, group) => {
          const links = group.split(',').map((raw) => {
            const number = raw.trim();
            const citation = citations[Number(number) - 1];
            if (!citation) return number;
            return `<a class="cite" href="${escapeHtml(citation.url)}" target="_blank" rel="noreferrer noopener" title="${escapeHtml(
              citation.title || citation.url
            )}">${number}</a>`;
          });
          return `<sup class="cites">${links.join('')}</sup>`;
        });
      })
      .join('');
  }

  function patchAssistant(node, message) {
    const answer = node.querySelector('[data-part="answer"]');
    const html = message.error
      ? `<div class="message-error">${escapeHtml(message.error)}</div>`
      : linkCitationMarkers(renderMarkdown(message.content || ''), message.citations);
    if (answer.dataset.html !== html) {
      answer.innerHTML = html;
      answer.dataset.html = html;
      wireCodeCopy(answer);
    }
    answer.classList.toggle('streaming', Boolean(message.streaming));
    if (message.streaming && !message.content && !message.reasoning) {
      answer.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
      answer.dataset.html = '';
    }
    renderThinking(node.querySelector('[data-part="thinking"]'), message);
    renderCitations(node.querySelector('[data-part="citations"]'), message);
    renderFooter(node.querySelector('[data-part="footer"]'), message);
  }

  function wireCodeCopy(scope) {
    scope.querySelectorAll('[data-copy]').forEach((button) => {
      button.addEventListener('click', () => {
        const code = button.parentElement.querySelector('code')?.textContent || '';
        navigator.clipboard?.writeText(code);
        button.textContent = 'Copied';
        setTimeout(() => {
          button.textContent = 'Copy';
        }, 1400);
      });
    });
  }

  function renderTranscript() {
    const session = activeSession();
    const messages = session?.messages || [];

    if (renderedSessionId !== (session?.id || null)) {
      refs.thread.innerHTML = '';
      messageNodes.clear();
      renderedSessionId = session?.id || null;
      stickToBottom = true;
    }

    const seen = new Set();
    messages.forEach((message) => {
      seen.add(message.id);
      let node = messageNodes.get(message.id);
      if (!node) {
        node = document.createElement('div');
        node.className = `message ${message.role}`;
        node.innerHTML = messageMarkup(message);
        refs.thread.append(node);
        messageNodes.set(message.id, node);
        if (message.role === 'user') wireCodeCopy(node);
      }
      if (message.role === 'assistant') patchAssistant(node, message);
    });

    messageNodes.forEach((node, id) => {
      if (seen.has(id)) return;
      node.remove();
      messageNodes.delete(id);
    });

    const empty = messages.length === 0;
    root.querySelector('.chat-view').classList.toggle('is-empty', empty);
    refs.greeting.hidden = !empty;
  }

  function scrollToBottom(force = false) {
    if (!force && !stickToBottom) return;
    refs.scroll.scrollTop = refs.scroll.scrollHeight;
  }

  function scheduleUpdate() {
    if (pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null;
      renderTranscript();
      scrollToBottom();
    });
  }

  /* ---------------------------------------------------------------- send */

  function buildApiMessages(session, upToIndex = Infinity) {
    const chat = chatState();
    const messages = [];
    if (chat.systemPrompt.trim()) messages.push({ role: 'system', content: chat.systemPrompt.trim() });

    session.messages.slice(0, upToIndex).forEach((message) => {
      if (message.role === 'user') {
        const images = (message.imageRefs || []).map((id) => mediaCache.get(id)).filter(Boolean);
        if (!images.length) {
          messages.push({ role: 'user', content: message.text });
          return;
        }
        const content = [];
        if (message.text) content.push({ type: 'text', text: message.text });
        images.forEach((url) => content.push({ type: 'image_url', image_url: { url } }));
        messages.push({ role: 'user', content });
        return;
      }
      if (message.content && !message.error) messages.push({ role: 'assistant', content: message.content });
    });

    return messages;
  }

  function buildPayload(session, upToIndex) {
    const chat = chatState();
    const caps = capabilities(chat.model);
    const veniceParameters = {
      include_venice_system_prompt: Boolean(chat.veniceSystemPrompt),
      strip_thinking_response: Boolean(chat.stripThinking),
      disable_thinking: Boolean(chat.disableThinking),
    };

    // Only send search flags to models that advertise support, otherwise the
    // request is rejected outright.
    if (caps.supportsWebSearch !== false) {
      veniceParameters.enable_web_search = chat.webSearch ? 'on' : 'off';
      veniceParameters.enable_web_scraping = Boolean(chat.webScraping);
      veniceParameters.enable_web_citations = Boolean(chat.webCitations);
      veniceParameters.include_search_results_in_stream = true;
    }
    if (caps.supportsXSearch && chat.xSearch) veniceParameters.enable_x_search = true;

    const payload = {
      model: chat.model,
      messages: buildApiMessages(session, upToIndex),
      venice_parameters: veniceParameters,
      stream_options: { include_usage: true },
    };

    if (chat.maxCompletionTokens !== '') payload.max_completion_tokens = Number(chat.maxCompletionTokens);
    if (chat.temperature !== '') payload.temperature = Number(chat.temperature);
    if (chat.topP !== '') payload.top_p = Number(chat.topP);
    if (chat.seed !== '') payload.seed = Number(chat.seed);
    if (chat.reasoningEffort && caps.supportsReasoningEffort !== false) {
      payload.reasoning_effort = chat.reasoningEffort;
    }
    if (chat.rawJson.trim()) {
      try {
        Object.assign(payload, JSON.parse(chat.rawJson));
      } catch {
        throw new Error('Raw JSON merge is not valid JSON.');
      }
    }
    return payload;
  }

  function ensureSession() {
    let session = activeSession();
    if (session) return session;
    session = {
      id: createId('chat'),
      title: 'New chat',
      model: chatState().model,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    state.history.chats.unshift(session);
    state.ui.activeChatId = session.id;
    return session;
  }

  async function send() {
    if (streaming) return;
    const chat = chatState();
    const text = refs.input.value.trim();
    const attachments = chat.attachments || [];

    if (!state.apiKey?.trim()) {
      setStatus('warning', 'Add your Venice API key in Settings first.');
      return;
    }
    if (!chat.model) {
      setStatus('warning', 'Pick a model first.');
      openModelPicker();
      return;
    }
    if (!text && !attachments.length) return;

    const session = ensureSession();
    session.model = chat.model;
    if (session.messages.length === 0) session.title = truncate(text || 'Image prompt', 60);

    session.messages.push({
      id: createId('msg'),
      role: 'user',
      text,
      imageRefs: attachments.map((item) => item.id),
      createdAt: new Date().toISOString(),
    });

    chat.draft = '';
    chat.attachments = [];
    refs.input.value = '';
    autoGrow();
    renderAttachments();

    await runCompletion(session);
  }

  async function regenerate(assistantMessageId) {
    if (streaming) return;
    const session = activeSession();
    if (!session) return;
    const index = session.messages.findIndex((message) => message.id === assistantMessageId);
    if (index === -1) return;
    // Drop this answer and anything after it, then re-ask from that point.
    session.messages = session.messages.slice(0, index);
    await runCompletion(session);
  }

  async function runCompletion(session) {
    const chat = chatState();
    const assistant = {
      id: createId('msg'),
      role: 'assistant',
      content: '',
      reasoning: '',
      citations: [],
      usage: null,
      model: chat.model,
      finishReason: '',
      error: '',
      streaming: true,
      createdAt: new Date().toISOString(),
    };

    let payload;
    try {
      payload = buildPayload(session, session.messages.length);
    } catch (error) {
      setStatus('error', error.message);
      return;
    }

    session.messages.push(assistant);
    session.updatedAt = new Date().toISOString();
    streaming = true;
    abortController = new AbortController();
    updateSendState();
    ctx.onSessionsChanged?.();
    save();
    renderTranscript();
    scrollToBottom(true);

    try {
      await api.streamChatCompletion(payload, {
        signal: abortController.signal,
        onChunk(chunk) {
          const delta = chunk.choices?.[0]?.delta || {};
          if (delta.content) assistant.content += delta.content;
          if (delta.reasoning_content) assistant.reasoning += delta.reasoning_content;

          const finish = chunk.choices?.[0]?.finish_reason;
          if (finish) assistant.finishReason = finish;
          if (chunk.usage) assistant.usage = chunk.usage;

          const citations = chunk.venice_parameters?.web_search_citations;
          if (Array.isArray(citations) && citations.length) assistant.citations = citations;

          scheduleUpdate();
        },
      });
      assistant.streaming = false;
      if (!assistant.content && !assistant.error) {
        assistant.error = 'The model returned an empty response.';
      }
    } catch (error) {
      assistant.streaming = false;
      if (error?.name === 'AbortError') {
        if (!assistant.content) assistant.error = 'Stopped.';
      } else {
        assistant.error = formatApiError(error);
        setStatus('error', assistant.error);
      }
    } finally {
      streaming = false;
      abortController = null;
      session.updatedAt = new Date().toISOString();
      updateSendState();
      save();
      ctx.onSessionsChanged?.();
      renderTranscript();
      scrollToBottom();
    }
  }

  function stop() {
    abortController?.abort();
  }

  /* --------------------------------------------------------------- public */

  function newChat() {
    if (streaming) stop();
    state.ui.activeChatId = '';
    chatState().draft = '';
    chatState().attachments = [];
    save();
    if (!root) return;
    refs.input.value = '';
    autoGrow();
    renderAttachments();
    update();
    refs.input.focus();
  }

  async function openChat(id) {
    if (streaming) stop();
    state.ui.activeChatId = id;
    save();
    await hydrateMedia();
    update();
  }

  // Pulls the image bytes for whatever the current session references.
  async function hydrateMedia() {
    const ids = new Set();
    (chatState().attachments || []).forEach((item) => ids.add(item.id));
    (activeSession()?.messages || []).forEach((message) => {
      (message.imageRefs || []).forEach((id) => ids.add(id));
    });
    const missing = [...ids].filter((id) => !mediaCache.has(id));
    if (!missing.length) return;

    const found = await getImages(missing);
    if (!Object.keys(found).length) return;
    Object.entries(found).forEach(([id, value]) => mediaCache.set(id, value));

    // User bubbles are built once and never patched, so a transcript rendered
    // before the bytes arrived is holding empty <img> slots. Force a rebuild.
    messageNodes.clear();
    renderedSessionId = null;
    if (refs.thread) refs.thread.innerHTML = '';
  }

  function update() {
    if (!root) return;
    refs.input.value = chatState().draft || '';
    autoGrow();
    renderAttachments();
    updateComposerChrome();
    renderTranscript();
    scrollToBottom(true);
  }

  function focusComposer() {
    refs.input?.focus();
  }

  document.addEventListener('click', (event) => {
    if (!root) return;
    if (refs.modelPopover?.hidden && refs.settingsPopover?.hidden) return;
    if (event.target.closest('.popover')) return;
    closePopovers();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePopovers();
  });

  return { mount, update, newChat, openChat, hydrateMedia, focusComposer, isStreaming: () => streaming, mediaCache };
}
