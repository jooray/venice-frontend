export const STORAGE_KEY = 'venice_studio_v2';
const LEGACY_KEY = 'venice_frontend_state_v1';

const DEFAULT_STATE = {
  apiKey: '',
  ui: {
    activeView: 'chat',
    sidebarOpen: false,
    activeChatId: '',
    activeAgentId: '',
    activeImageTool: 'generate',
    modelsType: 'all',
    modelsSearch: '',
  },
  settings: {
    persistKey: true,
    saveHistory: true,
    autoPollVideoJobs: true,
    sendOnEnter: true,
    showThinking: true,
  },
  chat: {
    model: '',
    systemPrompt: '',
    draft: '',
    // Attachments are {id, name} — the bytes live in IndexedDB, keyed by id.
    attachments: [],
    webSearch: true,
    webScraping: true,
    webCitations: true,
    xSearch: false,
    veniceSystemPrompt: true,
    stripThinking: true,
    disableThinking: false,
    temperature: '',
    topP: '',
    seed: '',
    maxCompletionTokens: '',
    reasoningEffort: '',
    rawJson: '',
  },
  agent: {
    model: '',
    systemPrompt: '',
    draft: '',
    // Attachments are {id, name} — the bytes live in IndexedDB, keyed by id.
    attachments: [],
    webSearch: false,
    webScraping: true,
    webCitations: true,
    xSearch: false,
    veniceSystemPrompt: true,
    stripThinking: true,
    disableThinking: false,
    temperature: '',
    topP: '',
    seed: '',
    maxCompletionTokens: '',
    reasoningEffort: '',
    rawJson: '',
  },
  history: {
    chats: [],
    agentChats: [],
    imageRuns: [],
    videoJobs: [],
  },
  forms: {
    video: {
      generationType: 'text-to-video',
      model: '',
      prompt: '',
      negativePrompt: 'low resolution, error, worst quality, low quality, defects',
      duration: '',
      aspectRatio: '',
      resolution: '',
      upscaleFactor: '',
      audio: true,
      imageSource: '',
      imageSourceName: '',
      endImageSource: '',
      endImageSourceName: '',
      audioSource: '',
      audioSourceName: '',
      videoSource: '',
      videoSourceName: '',
      referenceImagesText: '',
      sceneImagesText: '',
      elementsJson: '',
      rawJson: '',
    },
    imageGenerate: {
      model: '',
      prompt: '',
      negativePrompt: '',
      stylePreset: '',
      format: 'webp',
      variants: '1',
      quality: '',
      safeMode: true,
      hideWatermark: false,
      embedExifMetadata: false,
      enhancePrompt: false,
      cfgScale: '',
      steps: '',
      seed: '',
      width: '',
      height: '',
      aspectRatio: '',
      resolution: '',
      enableWebSearch: false,
      rawJson: '',
    },
    imageEdit: {
      modelId: '',
      prompt: '',
      aspectRatio: 'auto',
      imageSource: '',
      imageSourceName: '',
      rawJson: '',
    },
    imageMultiEdit: {
      modelId: '',
      prompt: '',
      imageOne: '',
      imageOneName: '',
      imageTwo: '',
      imageTwoName: '',
      imageThree: '',
      imageThreeName: '',
      rawJson: '',
    },
    imageUpscale: {
      imageSource: '',
      imageSourceName: '',
      scale: '2',
      enhance: true,
      enhanceCreativity: '0.5',
      enhancePrompt: '',
      replication: '0.35',
      rawJson: '',
    },
    imageBackground: {
      imageSource: '',
      imageSourceName: '',
      rawJson: '',
    },
  },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mergeDefaults(base, incoming) {
  if (Array.isArray(base)) return Array.isArray(incoming) ? incoming : base;
  if (!isPlainObject(base)) return incoming === undefined ? base : incoming;

  const result = { ...base };
  const source = isPlainObject(incoming) ? incoming : {};
  for (const key of Object.keys(source)) {
    result[key] = key in base ? mergeDefaults(base[key], source[key]) : source[key];
  }
  return result;
}

// Data URLs are never written to localStorage — image bytes belong in IndexedDB.
// Anything that slipped through is dropped so one pasted screenshot cannot blow
// the whole 5 MB quota and take the chat history down with it.
function sanitizeForStorage(value) {
  if (Array.isArray(value)) return value.map(sanitizeForStorage);
  if (isPlainObject(value)) {
    const output = {};
    for (const [key, nested] of Object.entries(value)) output[key] = sanitizeForStorage(nested);
    return output;
  }
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > 256) return '';
    if (value.startsWith('blob:')) return '';
    if (value.length > 40000) return value.slice(0, 40000);
  }
  return value;
}

export function createDefaultState() {
  return structuredClone(DEFAULT_STATE);
}

function migrateLegacy(next) {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return next;
    const legacy = JSON.parse(raw);
    if (legacy.apiKey) next.apiKey = legacy.apiKey;
    if (legacy.forms?.chat?.model) next.chat.model = legacy.forms.chat.model;
    if (legacy.forms?.chat?.systemPrompt) next.chat.systemPrompt = legacy.forms.chat.systemPrompt;
    if (legacy.forms) {
      next.forms = mergeDefaults(next.forms, {
        video: legacy.forms.video,
        imageGenerate: legacy.forms.imageGenerate,
        imageEdit: legacy.forms.imageEdit,
        imageMultiEdit: legacy.forms.imageMultiEdit,
        imageUpscale: legacy.forms.imageUpscale,
        imageBackground: legacy.forms.imageBackground,
      });
    }
  } catch {
    // A corrupt legacy blob is not worth failing the boot over.
  }
  return next;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return migrateLegacy(createDefaultState());
    return mergeDefaults(createDefaultState(), JSON.parse(raw));
  } catch {
    return createDefaultState();
  }
}

export function persistState(state) {
  const persisted = sanitizeForStorage({
    apiKey: state.settings.persistKey ? state.apiKey : '',
    ui: state.ui,
    settings: state.settings,
    chat: state.chat,
    history: state.settings.saveHistory
      ? state.history
      : { chats: [], agentChats: [], imageRuns: [], videoJobs: [] },
    forms: state.forms,
  });

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // Out of quota: shed the oldest chats until it fits rather than losing everything.
    const trimmed = { ...persisted, history: { ...persisted.history } };
    while (trimmed.history.chats.length > 1) {
      trimmed.history.chats = trimmed.history.chats.slice(0, Math.floor(trimmed.history.chats.length / 2));
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
        state.history.chats = trimmed.history.chats;
        return;
      } catch {
        // keep shedding
      }
    }
  }
}

export function createId(prefix = 'item') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

export function upsertHistoryItem(list, item, limit = 40) {
  return [item, ...list.filter((entry) => entry.id !== item.id)].slice(0, limit);
}

export function removeHistoryItem(list, id) {
  return list.filter((entry) => entry.id !== id);
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export async function filesToDataUrls(fileList) {
  const results = [];
  for (const file of Array.from(fileList || [])) {
    results.push({ name: file.name, dataUrl: await fileToDataUrl(file) });
  }
  return results;
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(filename, text, mime = 'application/json') {
  downloadBlob(filename, new Blob([text], { type: mime }));
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

export function formatDayGroup(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.floor((startOfToday - new Date(date.getFullYear(), date.getMonth(), date.getDate())) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'Previous 7 days';
  if (days < 30) return 'Previous 30 days';
  return 'Older';
}

export function truncate(value, max = 120) {
  if (!value) return '';
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
