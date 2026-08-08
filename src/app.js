import { VeniceApi, formatApiError } from './api.js';
import { loadState, persistState, createDefaultState, removeHistoryItem, formatDayGroup, truncate } from './state.js';
import { catalog, textModels, firstAvailableModel, hasModel, capabilities } from './catalog.js';
import { escapeHtml } from './markdown.js';
import { createChatView } from './chat.js';
import { createStudio } from './studio.js';
import { initPwa, checkForUpdate, applyUpdate, getCurrentVersion } from './pwa.js';
import { pruneImages, pruneTrails, putTrail } from './blobstore.js';

const NAV = [
  { id: 'chat', label: 'Chat', icon: '<path d="M21 12a8 8 0 0 1-8 8H7l-4 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z"/>' },
  { id: 'agent', label: 'Agent', icon: '<rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 7V4M9 13h.01M15 13h.01M9 16.5c1.8 1 4.2 1 6 0"/>' },
  { id: 'image', label: 'Image', icon: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-6 6"/>' },
  { id: 'video', label: 'Video', icon: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>' },
  { id: 'models', label: 'Models', icon: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>' },
  { id: 'docs', label: 'API', icon: '<path d="M4 5a2 2 0 0 1 2-2h11l3 3v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 9h8M8 13h8M8 17h5"/>' },
  { id: 'settings', label: 'Settings', icon: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 4.6 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 11.5 4a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9 2 2 0 1 1 0 4z"/>' },
];

const ICON = {
  panel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>',
  newChat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z"/><path d="M12 9v6M9 12h6"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
};

const state = loadState();
const api = new VeniceApi(() => state.apiKey || '');

const ui = {
  status: { kind: 'idle', text: '' },
  statusTimer: null,
};

let chatView = null;
let agentView = null;
let studio = null;
const refs = {};

function save() {
  persistState(state);
}

function isConversationView() {
  return state.ui.activeView === 'chat' || state.ui.activeView === 'agent';
}

function activeConversation() {
  return state.ui.activeView === 'agent' ? agentView : chatView;
}

function conversationSessions() {
  return state.ui.activeView === 'agent' ? state.history.agentChats : state.history.chats;
}

function activeConversationId() {
  return state.ui.activeView === 'agent' ? state.ui.activeAgentId : state.ui.activeChatId;
}

function setStatus(kind, text) {
  ui.status = { kind, text };
  renderStatus();
  clearTimeout(ui.statusTimer);
  if (kind !== 'error') {
    ui.statusTimer = setTimeout(() => {
      ui.status = { kind: 'idle', text: '' };
      renderStatus();
    }, 4000);
  }
}

function renderStatus() {
  const { kind, text } = ui.status;
  refs.toast.hidden = !text;
  refs.toast.className = `toast ${kind}`;
  refs.toast.textContent = text;
}

/* ------------------------------------------------------------------ shell */

function shellMarkup() {
  return `
    <div class="app" data-sidebar="${state.ui.sidebarOpen ? 'open' : 'closed'}">
      <div class="scrim" data-ref="scrim"></div>
      <aside class="sidebar" data-ref="sidebar">
        <div class="sidebar-head">
          <div class="wordmark">Venice<span>Studio</span></div>
          <button class="icon-btn" data-ref="collapseBtn" title="Collapse sidebar" aria-label="Collapse sidebar">${ICON.panel}</button>
        </div>
        <nav class="nav" data-ref="nav">
          ${NAV.map(
            (item) => `
            <button class="nav-item" data-nav="${item.id}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${item.icon}</svg>
              <span>${item.label}</span>
            </button>`
          ).join('')}
        </nav>
        <div class="chats-head">
          <span data-ref="chatsHead">Chats</span>
          <button class="text-btn" data-ref="newChatSidebar">New</button>
        </div>
        <div class="chat-list" data-ref="chatList"></div>
        <div class="sidebar-foot" data-ref="sidebarFoot"></div>
      </aside>

      <main class="main">
        <header class="topbar">
          <div class="topbar-left">
            <button class="icon-btn" data-ref="openBtn" title="Open sidebar" aria-label="Open sidebar">${ICON.panel}</button>
            <span class="topbar-title" data-ref="topTitle"></span>
          </div>
          <div class="topbar-right">
            <button class="pill-btn" data-ref="newChatTop">${ICON.newChat}<span>New chat</span></button>
          </div>
        </header>
        <div class="view" data-ref="view"></div>
      </main>

      <div class="toast" data-ref="toast" hidden></div>
      <div class="update-bar" data-ref="updateBar" hidden>
        <span data-ref="updateText">A new version is available.</span>
        <button class="btn small primary" data-ref="updateBtn">Refresh</button>
      </div>
    </div>`;
}

function mountShell() {
  const root = document.getElementById('app');
  root.innerHTML = shellMarkup();
  root.querySelectorAll('[data-ref]').forEach((node) => {
    refs[node.dataset.ref] = node;
  });
  refs.app = root.querySelector('.app');

  refs.collapseBtn.addEventListener('click', () => setSidebar(false));
  refs.openBtn.addEventListener('click', () => setSidebar(!state.ui.sidebarOpen));
  refs.scrim.addEventListener('click', () => setSidebar(false));
  refs.newChatTop.addEventListener('click', startNewChat);
  refs.newChatSidebar.addEventListener('click', startNewChat);
  refs.updateBtn.addEventListener('click', () => applyUpdate());

  root.querySelectorAll('[data-nav]').forEach((button) => {
    button.addEventListener('click', () => navigate(button.dataset.nav));
  });

  // Chat lives in its own container so switching views never tears down the
  // transcript or the composer's draft.
  refs.chatContainer = document.createElement('div');
  refs.chatContainer.className = 'view-pane';
  refs.agentContainer = document.createElement('div');
  refs.agentContainer.className = 'view-pane';
  refs.studioContainer = document.createElement('div');
  refs.studioContainer.className = 'view-pane studio-pane';
  refs.view.append(refs.chatContainer, refs.agentContainer, refs.studioContainer);

  document.addEventListener('keydown', (event) => {
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      setSidebar(!state.ui.sidebarOpen);
    }
    if (meta && event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      startNewChat();
    }
  });
}

function setSidebar(open) {
  state.ui.sidebarOpen = open;
  refs.app.dataset.sidebar = open ? 'open' : 'closed';
  save();
}

function navigate(view) {
  state.ui.activeView = view;
  save();
  if (window.matchMedia('(max-width: 900px)').matches) setSidebar(false);
  renderView();
  renderNav();
  // Chat and Agent keep separate histories, so the list follows the active tab.
  renderChatList();
}

function startNewChat() {
  if (!isConversationView()) navigate('chat');
  activeConversation().newChat();
  renderChatList();
}

function renderNav() {
  refs.nav.querySelectorAll('[data-nav]').forEach((button) => {
    button.classList.toggle('active', button.dataset.nav === state.ui.activeView);
  });
  // Studio pages carry their own heading, so the top bar stays empty there.
  refs.topTitle.textContent = '';
  refs.newChatTop.hidden = !isConversationView();
}

function renderView() {
  const view = state.ui.activeView;
  refs.chatContainer.hidden = view !== 'chat';
  refs.agentContainer.hidden = view !== 'agent';
  refs.studioContainer.hidden = isConversationView();
  if (isConversationView()) {
    const active = activeConversation();
    active.update();
    active.focusComposer();
  } else {
    studio.render();
  }
}

/* -------------------------------------------------------------- chat list */

function renderChatList() {
  const chats = conversationSessions();
  const activeId = activeConversationId();
  refs.chatsHead.textContent = state.ui.activeView === 'agent' ? 'Agent runs' : 'Chats';
  if (!chats.length) {
    refs.chatList.innerHTML = `<p class="sidebar-empty">No ${state.ui.activeView === 'agent' ? 'agent runs' : 'chats'} yet.</p>`;
    return;
  }

  const groups = new Map();
  chats.forEach((chat) => {
    const key = formatDayGroup(chat.updatedAt || chat.createdAt);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(chat);
  });

  refs.chatList.innerHTML = [...groups.entries()]
    .map(
      ([label, items]) => `
      <div class="chat-group">
        <div class="chat-group-label">${escapeHtml(label)}</div>
        ${items
          .map(
            (chat) => `
          <div class="chat-row ${chat.id === activeId ? 'active' : ''}" data-chat="${chat.id}">
            <button class="chat-open" data-chat-open="${chat.id}" title="${escapeHtml(chat.title || 'Chat')}">${escapeHtml(truncate(chat.title || 'New chat', 34))}</button>
            <button class="chat-delete" data-chat-delete="${chat.id}" title="Delete chat" aria-label="Delete chat">${ICON.trash}</button>
          </div>`
          )
          .join('')}
      </div>`
    )
    .join('');

  refs.chatList.querySelectorAll('[data-chat-open]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!isConversationView()) navigate('chat');
      await activeConversation().openChat(button.dataset.chatOpen);
      renderChatList();
      if (window.matchMedia('(max-width: 900px)').matches) setSidebar(false);
    });
  });

  refs.chatList.querySelectorAll('[data-chat-delete]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const id = button.dataset.chatDelete;
      if (state.ui.activeView === 'agent') {
        state.history.agentChats = removeHistoryItem(state.history.agentChats, id);
        if (state.ui.activeAgentId === id) agentView.newChat();
      } else {
        state.history.chats = removeHistoryItem(state.history.chats, id);
        if (state.ui.activeChatId === id) chatView.newChat();
      }
      save();
      renderChatList();
    });
  });
}

function renderSidebarFooter() {
  const balances = catalog.balances;
  const version = getCurrentVersion();
  refs.sidebarFoot.innerHTML = `
    ${balances
      ? `<div class="balance">
           ${balances.USD !== undefined ? `<span class="balance-chip">$${balances.USD.toFixed(2)}</span>` : ''}
           ${balances.DIEM !== undefined ? `<span class="balance-chip diem">${Math.round(balances.DIEM)} DIEM</span>` : ''}
         </div>`
      : ''}
    <div class="sidebar-meta">
      ${catalog.models.length ? `${catalog.models.length} models` : 'Catalog not loaded'}
      ${version ? ` · v${escapeHtml(version)}` : ''}
    </div>`;
}

/* ---------------------------------------------------------------- catalog */

async function refreshCatalog() {
  if (!state.apiKey?.trim()) {
    setStatus('warning', 'Add your Venice API key first.');
    if (state.ui.activeView !== 'settings') navigate('settings');
    return;
  }

  catalog.loading = true;
  catalog.error = '';
  setStatus('info', 'Loading Venice catalog…');

  try {
    const [models, traits, styles] = await Promise.all([
      api.getModels('all'),
      api.getModelTraits('text'),
      api.getImageStyles(),
    ]);

    catalog.models = models.data?.data || [];
    catalog.traits = traits.data?.data || {};
    catalog.imageStyles = styles.data?.data || [];
    catalog.lastLoadedAt = new Date().toISOString();

    ensureChatModel();
    studio.applyCatalogDefaults();
    save();

    setStatus('success', `Connected · ${catalog.models.length} models`);
    renderSidebarFooter();
    renderView();

    // Balances are a nice-to-have; a failure here must not look like a connection error.
    api
      .getRateLimits()
      .then((result) => {
        catalog.balances = result.data?.data?.balances || null;
        renderSidebarFooter();
        if (state.ui.activeView === 'settings') studio.render();
      })
      .catch(() => {});
  } catch (error) {
    catalog.error = formatApiError(error);
    setStatus('error', `Could not load the catalog: ${catalog.error}`);
  } finally {
    catalog.loading = false;
  }
}

/** Keeps the last-used model if it still exists, otherwise picks a sane default. */
function ensureChatModel() {
  const models = textModels();
  if (!models.length) return;
  const fallback = catalog.traits.default || catalog.traits.most_intelligent || firstAvailableModel(models);
  if (!hasModel(models, state.chat.model)) state.chat.model = fallback;
  // The agent needs a model that can actually call tools.
  if (!hasModel(models, state.agent.model) || !capabilities(state.agent.model).supportsFunctionCalling) {
    state.agent.model =
      (catalog.traits.function_calling_default && hasModel(models, catalog.traits.function_calling_default)
        ? catalog.traits.function_calling_default
        : models.find((model) => model.model_spec?.capabilities?.supportsFunctionCalling)?.id) || fallback;
  }
}

function resetState() {
  Object.assign(state, createDefaultState());
  save();
  chatView.newChat();
  renderChatList();
  renderSidebarFooter();
  renderNav();
  renderView();
  setStatus('warning', 'Local data was reset.');
}

/* ------------------------------------------------------------------- boot */

async function reportVersion(node) {
  if (!node) return;
  const version = getCurrentVersion();
  node.textContent = version ? `Build ${version}` : 'Build version unavailable (running unbuilt sources).';
}

async function init() {
  mountShell();

  const conversationCtx = {
    state,
    api,
    save,
    setStatus,
    onSessionsChanged: () => renderChatList(),
  };
  chatView = createChatView({ ...conversationCtx, mode: 'chat' });
  agentView = createChatView({ ...conversationCtx, mode: 'agent' });

  studio = createStudio({
    state,
    api,
    save,
    setStatus,
    refreshCatalog,
    resetState,
    reportVersion,
    checkForUpdate: async (explicit) => {
      const result = await checkForUpdate(explicit);
      if (!result.updateAvailable) setStatus('success', 'You are on the latest version.');
      return result;
    },
    onSessionsChanged: () => renderChatList(),
    onStateChanged: (path) => {
      if (path === 'apiKey') return;
      if (path.startsWith('settings.')) renderView();
    },
  });

  chatView.mount(refs.chatContainer);
  agentView.mount(refs.agentContainer);
  studio.mount(refs.studioContainer);

  renderNav();
  renderChatList();
  renderSidebarFooter();
  renderView();
  renderStatus();

  await chatView.hydrateMedia();
  await agentView.hydrateMedia();
  chatView.update();
  agentView.update();

  initPwa({
    onUpdate: () => {
      refs.updateBar.hidden = false;
    },
  }).then(renderSidebarFooter);

  if (state.apiKey?.trim()) {
    await refreshCatalog();
  } else {
    setStatus('info', 'Add your Venice API key in Settings to get started.');
    navigate('settings');
  }

  // One-time move of trails written inline by the previous build.
  let migrated = 0;
  for (const chat of state.history.agentChats) {
    for (const message of chat.messages) {
      if (!message.apiTrail?.length) continue;
      await putTrail(message.id, message.apiTrail);
      message.hasTrail = true;
      delete message.apiTrail;
      migrated += 1;
    }
  }
  if (migrated) save();

  // Drop image blobs and trails that nothing references any more.
  const keep = new Set();
  state.chat.attachments.forEach((item) => keep.add(item.id));
  state.history.chats.forEach((chat) => {
    chat.messages.forEach((message) => (message.imageRefs || []).forEach((id) => keep.add(id)));
  });
  state.history.imageRuns.forEach((run) => (run.imageRefs || []).forEach((id) => keep.add(id)));
  state.agent.attachments.forEach((item) => keep.add(item.id));
  state.history.agentChats.forEach((chat) => {
    chat.messages.forEach((message) => {
      (message.imageRefs || []).forEach((id) => keep.add(id));
      (message.steps || []).forEach((step) => (step.imageRefs || []).forEach((id) => keep.add(id)));
    });
  });
  pruneImages([...keep]);
  pruneTrails(
    state.history.agentChats.flatMap((chat) => chat.messages.filter((message) => message.hasTrail).map((message) => message.id))
  );
}

if (typeof document !== 'undefined') {
  init();
}
