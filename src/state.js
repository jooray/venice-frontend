export const STORAGE_KEY = 'venice_frontend_state_v1';

const DEFAULT_STATE = {
  apiKey: '',
  ui: {
    activeView: 'video',
    activeImageTool: 'generate',
    activeModelsType: 'all',
    modelsSearch: '',
    activeChatId: '',
    inspectorOpen: false,
    chatImageUrlModalOpen: false,
    chatImageUrlDraft: '',
    activeChatSessionId: '',
  },
  settings: {
    persistKeyInLocalStorage: true,
    saveHistory: true,
    autoPollVideoJobs: true,
    stripThinkingByDefault: true,
  },
  history: {
    videoJobs: [],
    imageRuns: [],
    chatSessions: [],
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
      safeMode: true,
      hideWatermark: false,
      embedExifMetadata: false,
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
    chat: {
      model: '',
      systemPrompt: '',
      message: '',
      temperature: '',
      topP: '',
      seed: '',
      maxCompletionTokens: '1024',
      reasoningEffort: '',
      includeVeniceSystemPrompt: true,
      stripThinking: true,
      enableWebSearch: false,
      enableWebScraping: false,
      enableWebCitations: true,
      disableThinking: false,
      imageUrlsText: '',
      imageAttachments: [],
      imageAttachmentNames: [],
      rawJson: '',
    },
  },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mergeDefaults(base, incoming) {
  if (Array.isArray(base)) {
    return Array.isArray(incoming) ? incoming : base;
  }
  if (!isPlainObject(base)) {
    return incoming === undefined ? base : incoming;
  }

  const result = { ...base };
  const source = isPlainObject(incoming) ? incoming : {};
  for (const key of Object.keys(source)) {
    if (!(key in base)) {
      result[key] = source[key];
      continue;
    }
    result[key] = mergeDefaults(base[key], source[key]);
  }
  return result;
}

function sanitizeForStorage(value) {
  if (Array.isArray(value)) return value.map(sanitizeForStorage);

  if (isPlainObject(value)) {
    const output = {};
    for (const [key, nested] of Object.entries(value)) {
      output[key] = sanitizeForStorage(nested);
    }
    return output;
  }

  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > 256) return '';
    if (value.startsWith('blob:')) return '';
    if (value.length > 20000) return value.slice(0, 20000);
  }

  return value;
}

export function createDefaultState() {
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    return mergeDefaults(createDefaultState(), JSON.parse(raw));
  } catch {
    return createDefaultState();
  }
}

export function persistState(state) {
  const persisted = sanitizeForStorage({
    apiKey: state.settings.persistKeyInLocalStorage ? state.apiKey : '',
    ui: state.ui,
    settings: state.settings,
    history: state.settings.saveHistory
      ? state.history
      : { videoJobs: [], imageRuns: [], chatSessions: [] },
    forms: state.forms,
  });

  localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
}

export function createId(prefix = 'item') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

export function upsertHistoryItem(list, item, limit = 40) {
  const next = [item, ...list.filter((entry) => entry.id !== item.id)];
  return next.slice(0, limit);
}

export function removeHistoryItem(list, id) {
  return list.filter((entry) => entry.id !== id);
}

export function setByPath(target, path, value) {
  const parts = path.split('.');
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index];
    if (!isPlainObject(cursor[key])) cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
}

export function getByPath(target, path) {
  return path.split('.').reduce((acc, key) => acc?.[key], target);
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
  const files = Array.from(fileList || []);
  const results = [];
  for (const file of files) {
    const dataUrl = await fileToDataUrl(file);
    results.push({ name: file.name, dataUrl });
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

export function formatRelativeDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${remainder}s`;
}

export function truncate(value, max = 120) {
  if (!value) return '';
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
