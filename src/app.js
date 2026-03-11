import { VeniceApi, formatApiError, imageItemToDataUrl, base64ToBlobUrl } from './api.js';
import {
  createDefaultState,
  loadState,
  persistState,
  createId,
  upsertHistoryItem,
  removeHistoryItem,
  fileToDataUrl,
  filesToDataUrls,
  downloadBlob,
  downloadText,
  formatDateTime,
  formatRelativeDuration,
  truncate,
} from './state.js';
import {
  docOverview,
  endpointGroups,
  errorCodes,
  responseHeaders,
  rateLimitTables,
  implementationNotes,
} from './docs-data.js';

const VIEW_META = {
  video: {
    title: 'Video Studio',
    description: 'Quote, queue, poll, preview, download, and manually clean up Venice video jobs with dynamic model capabilities.',
  },
  image: {
    title: 'Image Studio',
    description: 'Generate, edit, multi-edit, upscale, and remove backgrounds using live Venice image and inpaint models.',
  },
  chat: {
    title: 'Chat Studio',
    description: 'Use Venice chat completions with model traits, system prompts, search toggles, and optional image inputs.',
  },
  models: {
    title: 'Model Browser',
    description: 'Explore the live Venice catalog by type, capability, privacy mode, and model-specific constraints.',
  },
  docs: {
    title: 'API Docs Snapshot',
    description: 'A local reference view summarizing the Venice endpoints, errors, headers, and rate-limiting guidance used by this front-end.',
  },
  settings: {
    title: 'Settings',
    description: 'Manage API key storage, local history, export/reset tools, and catalog refresh behavior.',
  },
};

const IMAGE_TOOL_META = {
  generate: { label: 'Generate' },
  edit: { label: 'Edit' },
  multi: { label: 'Multi-edit' },
  upscale: { label: 'Upscale' },
  background: { label: 'Background remove' },
};

const appState = {
  state: loadState(),
  catalog: {
    models: [],
    traits: {},
    compatibility: {},
    imageStyles: [],
    lastLoadedAt: '',
    loading: false,
    error: '',
  },
  runtime: {
    status: { kind: 'warning', text: 'Enter an API key and load the live Venice catalog.' },
    currentResponse: null,
    selectedModelId: '',
    pollingTimers: {},
    chatAbortController: null,
    chatStreaming: false,
    chatPendingSessionId: '',
    imagePending: false,
    imageAbortController: null,
  },
};

const api = new VeniceApi(() => appState.state.apiKey || '');

function appRoot() {
  return document.getElementById('app');
}

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderMarkdown(markdown = '') {
  const codeBlocks = [];
  let escaped = escapeHtml(markdown).replace(/```([\s\S]*?)```/g, (_, code) => {
    const token = `__CODE_BLOCK_${codeBlocks.length}__`;
    codeBlocks.push(`<pre class="output-box"><code>${code.trim()}</code></pre>`);
    return token;
  });

  escaped = escaped
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');

  const lines = escaped.split('\n');
  const parts = [];
  let inList = false;
  let inTable = false;

  function closeList() {
    if (inList) {
      parts.push('</ul>');
      inList = false;
    }
  }

  function closeTable() {
    if (inTable) {
      parts.push('</tbody></table>');
      inTable = false;
    }
  }

  lines.forEach((line) => {
    if (!line.trim()) {
      closeList();
      closeTable();
      return;
    }

    if (line.includes('|')) {
      closeList();
      const cells = line.split('|').map((cell) => cell.trim()).filter(Boolean);
      if (cells.length >= 2) {
        if (!inTable) {
          parts.push('<table><tbody>');
          inTable = true;
        }
        parts.push(`<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`);
        return;
      }
    }

    closeTable();

    const listMatch = line.match(/^(\s*)- (.*)$/);
    if (listMatch) {
      if (!inList) {
        parts.push('<ul>');
        inList = true;
      }
      const indent = Math.floor((listMatch[1] || '').length / 2);
      parts.push(`<li class="indent-${Math.min(indent, 4)}">${listMatch[2]}</li>`);
      return;
    }

    closeList();

    if (line.startsWith('<h1>') || line.startsWith('<h2>') || line.startsWith('<h3>') || line.startsWith('__CODE_BLOCK_')) {
      parts.push(line);
    } else {
      parts.push(`<p>${line}</p>`);
    }
  });

  closeList();
  closeTable();

  let html = parts.join('');
  codeBlocks.forEach((block, index) => {
    html = html.replace(`__CODE_BLOCK_${index}__`, block);
  });
  return html;
}

function saveState() {
  persistState(appState.state);
}

function setStatus(kind, text) {
  appState.runtime.status = { kind, text };
  render();
}

function getModelsByType(type = 'all') {
  if (type === 'all') return appState.catalog.models;
  return appState.catalog.models.filter((model) => model.type === type);
}

function getModelById(id) {
  return appState.catalog.models.find((model) => model.id === id);
}

function getVideoModels() {
  return getModelsByType('video').filter((model) => model.model_spec?.constraints?.model_type);
}

function getVideoModelsByGenerationType(generationType = appState.state.forms.video.generationType) {
  return getVideoModels().filter((model) => model.model_spec?.constraints?.model_type === generationType);
}

function getImageModels() {
  return getModelsByType('image');
}

function getInpaintModels() {
  return getModelsByType('inpaint');
}

function getUpscaleModels() {
  return getModelsByType('upscale');
}

function getTextModels() {
  return getModelsByType('text');
}

function firstAvailableModel(list, fallback = '') {
  return list[0]?.id || fallback;
}

function hasModel(list, id) {
  return list.some((model) => model.id === id);
}

function pickAllowedValue(currentValue, allowedValues, fallback = '') {
  if (!allowedValues?.length) return fallback;
  if (allowedValues.includes(currentValue)) return currentValue;
  return allowedValues[0] || fallback;
}

function syncVideoFormForModel() {
  const form = appState.state.forms.video;
  const model = getModelById(form.model);
  const constraints = model?.model_spec?.constraints || {};

  if (constraints.model_type) {
    form.generationType = constraints.model_type;
  }

  form.duration = pickAllowedValue(form.duration, constraints.durations || [], form.duration || '5s');

  if (constraints.resolutions?.length) {
    form.resolution = pickAllowedValue(form.resolution, constraints.resolutions, constraints.resolutions[0]);
  } else {
    form.resolution = '';
  }

  if (constraints.aspect_ratios?.length) {
    form.aspectRatio = pickAllowedValue(form.aspectRatio, constraints.aspect_ratios, constraints.aspect_ratios[0]);
  } else {
    form.aspectRatio = '';
  }

  if (!constraints.audio) {
    form.audio = false;
  } else if (!constraints.audio_configurable) {
    form.audio = true;
  }
}

function syncVideoFormForGenerationType() {
  const form = appState.state.forms.video;
  const models = getVideoModelsByGenerationType(form.generationType);

  if (!hasModel(models, form.model)) {
    form.model = firstAvailableModel(models);
  }

  syncVideoFormForModel();
}

function syncImageGenerateFormForModel() {
  const form = appState.state.forms.imageGenerate;
  const model = getModelById(form.model);
  const constraints = model?.model_spec?.constraints || {};
  const allowedRatios = constraints.aspectRatios || [];
  const allowedResolutions = constraints.resolutions || [];

  if (allowedRatios.length) {
    form.aspectRatio = pickAllowedValue(
      form.aspectRatio,
      allowedRatios,
      constraints.defaultAspectRatio || allowedRatios[0]
    );
  } else {
    form.aspectRatio = '';
  }

  if (allowedResolutions.length) {
    form.resolution = pickAllowedValue(
      form.resolution,
      allowedResolutions,
      constraints.defaultResolution || allowedResolutions[0]
    );
  } else {
    form.resolution = '';
  }
}

function ensureDefaultsFromCatalog() {
  if (!appState.catalog.models.length) return;

  const videoModels = getVideoModels();
  const imageModels = getImageModels();
  const inpaintModels = getInpaintModels();
  const chatModels = getTextModels();

  if (!['text-to-video', 'image-to-video'].includes(appState.state.forms.video.generationType)) {
    appState.state.forms.video.generationType = 'text-to-video';
  }

  if (!hasModel(videoModels, appState.state.forms.video.model)) {
    appState.state.forms.video.model = firstAvailableModel(
      getVideoModelsByGenerationType(appState.state.forms.video.generationType),
      firstAvailableModel(videoModels)
    );
  }

  if (!hasModel(imageModels, appState.state.forms.imageGenerate.model)) {
    appState.state.forms.imageGenerate.model = firstAvailableModel(imageModels);
  }

  if (!hasModel(inpaintModels, appState.state.forms.imageEdit.modelId)) {
    appState.state.forms.imageEdit.modelId = firstAvailableModel(inpaintModels, 'qwen-edit');
  }

  if (!hasModel(inpaintModels, appState.state.forms.imageMultiEdit.modelId)) {
    appState.state.forms.imageMultiEdit.modelId = firstAvailableModel(inpaintModels, 'qwen-edit');
  }

  if (!hasModel(chatModels, appState.state.forms.chat.model)) {
    appState.state.forms.chat.model =
      appState.catalog.traits.default ||
      firstAvailableModel(chatModels);
  }

  syncVideoFormForGenerationType();
  syncImageGenerateFormForModel();
  appState.state.forms.chat.stripThinking = Boolean(appState.state.forms.chat.stripThinking);

  saveState();
}

async function refreshCatalog() {
  if (!appState.state.apiKey?.trim()) {
    setStatus('warning', 'Add a Venice API key first.');
    return;
  }

  appState.catalog.loading = true;
  appState.catalog.error = '';
  setStatus('warning', 'Loading live Venice model catalog…');
  render();

  try {
    const [modelsRes, traitsRes, compatibilityRes, stylesRes] = await Promise.all([
      api.getModels('all'),
      api.getModelTraits('text'),
      api.getCompatibilityMapping(),
      api.getImageStyles(),
    ]);

    appState.catalog.models = modelsRes.data?.data || [];
    appState.catalog.traits = traitsRes.data?.data || {};
    appState.catalog.compatibility = compatibilityRes.data?.data || {};
    appState.catalog.imageStyles = stylesRes.data?.data || [];
    appState.catalog.lastLoadedAt = new Date().toISOString();
    ensureDefaultsFromCatalog();
    setStatus('success', `Loaded ${appState.catalog.models.length} live models from Venice.`);
  } catch (error) {
    appState.catalog.error = formatApiError(error);
    setStatus('error', `Failed to load model catalog: ${appState.catalog.error}`);
  } finally {
    appState.catalog.loading = false;
    render();
  }
}

function toJsonOrNull(text) {
  if (!text?.trim()) return null;
  return JSON.parse(text);
}

function splitLines(text) {
  return (text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function shouldRenderAfterInput(path) {
  return [
    'forms.video.generationType',
    'forms.video.model',
    'forms.imageGenerate.model',
    'ui.activeModelsType',
    'ui.modelsSearch',
    'settings.stripThinkingByDefault',
  ].includes(path);
}

function syncStateAfterInput(path, target) {
  if (path === 'forms.video.generationType') {
    syncVideoFormForGenerationType();
  }
  if (path === 'forms.video.model') {
    syncVideoFormForModel();
  }
  if (path === 'forms.imageGenerate.model') {
    syncImageGenerateFormForModel();
  }
  if (path === 'settings.stripThinkingByDefault') {
    appState.state.forms.chat.stripThinking = target.checked;
  }
}

function buildVideoPayload() {
  const form = appState.state.forms.video;
  const model = getModelById(form.model);
  const constraints = model?.model_spec?.constraints || {};
  const payload = {
    model: form.model,
    prompt: form.prompt.trim(),
    negative_prompt: form.negativePrompt.trim(),
    duration: form.duration,
  };

  if (form.resolution) payload.resolution = form.resolution;
  if (form.aspectRatio && constraints.aspect_ratios?.length) payload.aspect_ratio = form.aspectRatio;
  if (constraints.audio_configurable) payload.audio = Boolean(form.audio);
  if (constraints.model_type === 'image-to-video' && form.imageSource) payload.image_url = form.imageSource;
  if (constraints.model_type === 'image-to-video' && form.endImageSource) payload.end_image_url = form.endImageSource;
  if (constraints.audio_input && form.audioSource) payload.audio_url = form.audioSource;
  if (constraints.video_input && form.videoSource) payload.video_url = form.videoSource;
  if (constraints.model_type === 'image-to-video' && form.referenceImagesText.trim()) payload.reference_image_urls = splitLines(form.referenceImagesText);
  if (constraints.model_type === 'image-to-video' && form.sceneImagesText.trim()) payload.scene_image_urls = splitLines(form.sceneImagesText);
  if (constraints.model_type === 'image-to-video' && form.elementsJson.trim()) payload.elements = toJsonOrNull(form.elementsJson);
  if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));

  return payload;
}

function getSelectedVideoConstraints() {
  const form = appState.state.forms.video;
  const model = getModelById(form.model);
  return model?.model_spec?.constraints || {};
}

function validateVideoForm(forQuote = false) {
  const form = appState.state.forms.video;
  const constraints = getSelectedVideoConstraints();
  const modelType = constraints.model_type;

  if (!form.model) return 'Choose a video model first.';
  if (!forQuote && !form.prompt.trim()) return 'Enter a video prompt first.';
  if (modelType === 'image-to-video' && !form.imageSource.trim()) {
    return 'This model needs a reference image URL/data URL.';
  }
  if (forQuote) return '';
  if (constraints.video_input && !constraints.image_input && !form.videoSource.trim()) {
    return 'This model needs a reference video URL/data URL.';
  }
  return '';
}

function buildVideoQuotePayload() {
  const form = appState.state.forms.video;
  const model = getModelById(form.model);
  const constraints = model?.model_spec?.constraints || {};
  const payload = {
    model: form.model,
    duration: form.duration,
  };
  if (form.resolution && constraints.resolutions?.length) payload.resolution = form.resolution;
  if (form.aspectRatio && constraints.aspect_ratios?.length) payload.aspect_ratio = form.aspectRatio;
  if (constraints.audio_configurable) payload.audio = Boolean(form.audio);
  return payload;
}

function formatDurationMs(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 'n/a';
  if (number >= 1000) return `${(number / 1000).toFixed(number % 1000 === 0 ? 0 : 1)}s`;
  return `${number}ms`;
}

function renderVideoStatusSummary(item) {
  const data = item.lastResponse || {};
  if (item.status === 'COMPLETED') {
    return `
      <div class="status-summary-grid">
        <div class="kpi compact-kpi"><div class="muted tiny">Status</div><div class="value">Complete</div></div>
        <div class="kpi compact-kpi"><div class="muted tiny">File type</div><div class="value">${escapeHtml(data.contentType || 'video')}</div></div>
        <div class="kpi compact-kpi"><div class="muted tiny">Size</div><div class="value">${escapeHtml(data.size ? `${Math.round(data.size / 1024 / 1024 * 10) / 10} MB` : 'n/a')}</div></div>
      </div>
    `;
  }

  if (!data || typeof data !== 'object') return '';

  const average = data.average_execution_time ? formatDurationMs(data.average_execution_time) : '';
  const elapsed = data.execution_duration ? formatDurationMs(data.execution_duration) : '';
  return `
    <div class="status-summary-grid">
      <div class="kpi compact-kpi"><div class="muted tiny">Status</div><div class="value">${escapeHtml(data.status || item.status || 'unknown')}</div></div>
      ${average ? `<div class="kpi compact-kpi"><div class="muted tiny">Typical runtime</div><div class="value">${escapeHtml(average)}</div></div>` : ''}
      ${elapsed ? `<div class="kpi compact-kpi"><div class="muted tiny">Elapsed</div><div class="value">${escapeHtml(elapsed)}</div></div>` : ''}
    </div>
  `;
}

async function quoteVideo() {
  try {
    const validationError = validateVideoForm(true);
    if (validationError) {
      setStatus('warning', validationError);
      return;
    }
    const payload = buildVideoQuotePayload();
    const result = await api.quoteVideo(payload);
    appState.runtime.currentResponse = result.data;
    setStatus('success', `Video quote: ${result.data.quote} USD`);
  } catch (error) {
    setStatus('error', formatApiError(error));
  }
}

function schedulePoll(jobId) {
  clearScheduledPoll(jobId);
  appState.runtime.pollingTimers[jobId] = window.setTimeout(() => {
    pollVideoJob(jobId, true);
  }, 6000);
}

function clearScheduledPoll(jobId) {
  const timer = appState.runtime.pollingTimers[jobId];
  if (timer) {
    window.clearTimeout(timer);
    delete appState.runtime.pollingTimers[jobId];
  }
}

async function restoreCompletedVideoPreviews() {
  const restorableJobs = appState.state.history.videoJobs.filter((item) => item.status === 'COMPLETED' && !item.downloadUrl);
  if (!restorableJobs.length) return;

  for (const item of restorableJobs) {
    try {
      const result = await api.retrieveVideo({ model: item.model, queue_id: item.queueId });
      const contentType = result.contentType || '';
      if (!contentType.includes('application/json')) {
        const objectUrl = URL.createObjectURL(result.data);
        item.objectUrl = objectUrl;
        item.downloadUrl = objectUrl;
        item.lastResponse = { contentType, size: result.data.size };
        item.updatedAt = new Date().toISOString();
      }
    } catch {
      // keep history item intact; preview can be restored manually with Poll
    }
  }

  saveState();
  render();
}

function restoreBinaryImageObjectUrls() {
  const binaryRuns = appState.state.history.imageRuns.filter((run) => Array.isArray(run.objectUrls) && run.objectUrls.length);
  binaryRuns.forEach((run) => {
    run.images = [];
    run.objectUrls = [];
  });
  if (binaryRuns.length) {
    saveState();
  }
}

async function queueVideo() {
  try {
    const validationError = validateVideoForm(false);
    if (validationError) {
      setStatus('warning', validationError);
      return;
    }
    const payload = buildVideoPayload();
    const result = await api.queueVideo(payload);
    const item = {
      id: createId('video'),
      queueId: result.data.queue_id,
      model: result.data.model,
      prompt: payload.prompt,
      createdAt: new Date().toISOString(),
      status: 'QUEUED',
      lastResponse: result.data,
      downloadUrl: '',
      objectUrl: '',
      lastError: '',
    };
    appState.state.history.videoJobs = upsertHistoryItem(appState.state.history.videoJobs, item, 50);
    appState.runtime.currentResponse = result.data;
    saveState();
    setStatus('success', `Queued video job ${result.data.queue_id}`);
    render();
    if (appState.state.settings.autoPollVideoJobs) {
      pollVideoJob(item.id, true);
    }
  } catch (error) {
    setStatus('error', formatApiError(error));
  }
}

async function pollVideoJob(jobId, silent = false) {
  const item = appState.state.history.videoJobs.find((entry) => entry.id === jobId);
  if (!item) return;

  try {
    const result = await api.retrieveVideo({ model: item.model, queue_id: item.queueId });
    const contentType = result.contentType || '';

    if (contentType.includes('application/json')) {
      item.status = result.data.status || 'PROCESSING';
      item.lastResponse = result.data;
      item.updatedAt = new Date().toISOString();
      item.lastError = '';
      if (!silent) setStatus('warning', `Video job ${item.queueId} is still processing.`);
      if (appState.state.settings.autoPollVideoJobs) schedulePoll(jobId);
    } else {
      clearScheduledPoll(jobId);
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      const objectUrl = URL.createObjectURL(result.data);
      item.objectUrl = objectUrl;
      item.downloadUrl = objectUrl;
      item.status = 'COMPLETED';
      item.updatedAt = new Date().toISOString();
      item.lastError = '';
      item.lastResponse = { contentType, size: result.data.size };
      setStatus('success', `Video job ${item.queueId} finished and is ready to preview or download.`);
    }
    saveState();
    render();
  } catch (error) {
    clearScheduledPoll(jobId);
    item.lastError = formatApiError(error);
    item.status = 'ERROR';
    item.updatedAt = new Date().toISOString();
    saveState();
    setStatus('error', `Video job ${item.queueId}: ${item.lastError}`);
  }
}

async function completeVideo(jobId) {
  const item = appState.state.history.videoJobs.find((entry) => entry.id === jobId);
  if (!item) return;
  try {
    const result = await api.completeVideo({ model: item.model, queue_id: item.queueId });
    clearScheduledPoll(jobId);
    if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    item.objectUrl = '';
    item.downloadUrl = '';
    item.completedAt = new Date().toISOString();
    item.cleanupResponse = result.data;
    item.status = result.data.success ? 'CLEANED_UP' : item.status;
    saveState();
    setStatus('success', `Video cleanup ${result.data.success ? 'succeeded' : 'did not complete'} for ${item.queueId}.`);
    render();
  } catch (error) {
    setStatus('error', formatApiError(error));
  }
}

function buildImageGeneratePayload() {
  const form = appState.state.forms.imageGenerate;
  const payload = {
    model: form.model,
    prompt: form.prompt.trim(),
    format: form.format,
    safe_mode: Boolean(form.safeMode),
    hide_watermark: Boolean(form.hideWatermark),
    embed_exif_metadata: Boolean(form.embedExifMetadata),
    enable_web_search: Boolean(form.enableWebSearch),
  };
  if (form.negativePrompt.trim()) payload.negative_prompt = form.negativePrompt.trim();
  if (form.stylePreset) payload.style_preset = form.stylePreset;
  if (form.variants) payload.variants = Number(form.variants);
  if (form.cfgScale) payload.cfg_scale = Number(form.cfgScale);
  if (form.steps) payload.steps = Number(form.steps);
  if (form.seed) payload.seed = Number(form.seed);
  if (form.width) payload.width = Number(form.width);
  if (form.height) payload.height = Number(form.height);
  if (form.aspectRatio) payload.aspect_ratio = form.aspectRatio;
  if (form.resolution) payload.resolution = form.resolution;
  if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));
  return payload;
}

function imageRunFromResponse(kind, payload, responseData) {
  const data = responseData.data || responseData.images || [];
  const mime = imageMimeFromFormat(payload.format || responseData.request?.data?.format || 'png');
  const objectUrls = [];
  const images = data
    .map((item) => {
      if (typeof item === 'string' && !item.startsWith('data:') && !item.startsWith('http://') && !item.startsWith('https://')) {
        const url = base64ToBlobUrl(item, mime);
        objectUrls.push(url);
        return url;
      }
      return imageItemToDataUrl(item, mime);
    })
    .filter(Boolean);

  return {
    id: createId('image'),
    kind,
    model: payload.model || payload.modelId || 'n/a',
    prompt: payload.prompt || payload.enhancePrompt || '',
    createdAt: new Date().toISOString(),
    payload,
    response: responseData,
    images,
    objectUrls,
    summary: {
      count: images.length,
      totalMs: responseData.timing?.total || 0,
      queueMs: responseData.timing?.inferenceQueueTime || 0,
      inferenceMs: responseData.timing?.inferenceDuration || 0,
      size: responseData.request?.data?.width && responseData.request?.data?.height
        ? `${responseData.request.data.width}x${responseData.request.data.height}`
        : payload.aspect_ratio || 'n/a',
      format: responseData.request?.data?.format || payload.format || 'image',
    },
  };
}

function renderImageRunSummary(run) {
  const summary = run.summary || {};
  return `
    <div class="status-summary-grid">
      <div class="kpi compact-kpi"><div class="muted tiny">Images</div><div class="value">${escapeHtml(String(summary.count || run.images?.length || 0))}</div></div>
      <div class="kpi compact-kpi"><div class="muted tiny">Format</div><div class="value">${escapeHtml(summary.format || 'n/a')}</div></div>
      <div class="kpi compact-kpi"><div class="muted tiny">Size</div><div class="value">${escapeHtml(summary.size || 'n/a')}</div></div>
      <div class="kpi compact-kpi"><div class="muted tiny">Total time</div><div class="value">${escapeHtml(summary.totalMs ? formatDurationMs(summary.totalMs) : 'n/a')}</div></div>
    </div>
  `;
}

function stopImageRequest() {
  if (appState.runtime.imageAbortController) {
    appState.runtime.imageAbortController.abort();
  }
}

function registerImageObjectUrls(run) {
  run.objectUrls = Array.isArray(run.objectUrls) ? run.objectUrls : [];
}

function imageMimeFromFormat(format) {
  if (format === 'jpg' || format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  return 'image/png';
}

async function restoreImageHistoryPreviews() {
  const runs = appState.state.history.imageRuns.filter((run) => {
    if (run.kind !== 'generate') return false;
    if (run.images?.length) return false;
    return Array.isArray(run.response?.images) && run.response.images.length > 0;
  });

  if (!runs.length) return;

  for (const run of runs) {
    const mime = imageMimeFromFormat(run.payload?.format || 'png');
    run.objectUrls = [];
    run.images = (run.response.images || [])
      .map((item) => {
        if (typeof item === 'string' && !item.startsWith('data:') && !item.startsWith('http://') && !item.startsWith('https://')) {
          const url = base64ToBlobUrl(item, mime);
          run.objectUrls.push(url);
          return url;
        }
        return imageItemToDataUrl(item, mime);
      })
      .filter(Boolean);
  }

  saveState();
  render();
}

async function runImageGenerate() {
  try {
    if (!appState.state.forms.imageGenerate.model) {
      setStatus('warning', 'Choose an image model first.');
      return;
    }
    if (!appState.state.forms.imageGenerate.prompt.trim()) {
      setStatus('warning', 'Enter an image prompt first.');
      return;
    }
    appState.runtime.imagePending = true;
    appState.runtime.imageAbortController = new AbortController();
    setStatus('warning', 'Generating image with Venice...');
    render();
    const payload = buildImageGeneratePayload();
    const result = await api.generateImage(payload, { signal: appState.runtime.imageAbortController.signal });
    const run = imageRunFromResponse('generate', payload, result.data);
    appState.state.history.imageRuns = upsertHistoryItem(appState.state.history.imageRuns, run, 50);
    appState.runtime.currentResponse = result.data;
    saveState();
    setStatus('success', `Generated ${run.images.length || 0} image(s).`);
    render();
  } catch (error) {
    if (error?.name === 'AbortError') {
      setStatus('warning', 'Image request was stopped.');
      render();
      return;
    }
    setStatus('error', formatApiError(error));
  } finally {
    appState.runtime.imagePending = false;
    appState.runtime.imageAbortController = null;
  }
}

async function runImageEdit() {
  try {
    const form = appState.state.forms.imageEdit;
    if (!form.modelId) {
      setStatus('warning', 'Choose an edit model first.');
      return;
    }
    if (!form.prompt.trim()) {
      setStatus('warning', 'Enter an edit prompt first.');
      return;
    }
    if (!form.imageSource.trim()) {
      setStatus('warning', 'Add an image URL/data URL or upload an image first.');
      return;
    }
    appState.runtime.imagePending = true;
    appState.runtime.imageAbortController = new AbortController();
    setStatus('warning', 'Running image edit with Venice...');
    render();
    const payload = { modelId: form.modelId, prompt: form.prompt.trim(), image: form.imageSource };
    if (form.aspectRatio && form.aspectRatio !== 'auto') payload.aspect_ratio = form.aspectRatio;
    if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));
    const result = await api.editImage(payload, { signal: appState.runtime.imageAbortController.signal });
    const blobUrl = URL.createObjectURL(result.data);
    const run = {
      id: createId('image'),
      kind: 'edit',
      model: payload.modelId,
      prompt: payload.prompt,
      createdAt: new Date().toISOString(),
      payload,
      response: { contentType: result.contentType, size: result.data.size },
      images: [blobUrl],
      objectUrls: [blobUrl],
    };
    appState.state.history.imageRuns = upsertHistoryItem(appState.state.history.imageRuns, run, 50);
    saveState();
    setStatus('success', 'Edited image successfully.');
    render();
  } catch (error) {
    if (error?.name === 'AbortError') {
      setStatus('warning', 'Image request was stopped.');
      render();
      return;
    }
    setStatus('error', formatApiError(error));
  } finally {
    appState.runtime.imagePending = false;
    appState.runtime.imageAbortController = null;
  }
}

async function runImageMultiEdit() {
  try {
    const form = appState.state.forms.imageMultiEdit;
    const images = [form.imageOne, form.imageTwo, form.imageThree].filter(Boolean);
    if (!form.modelId) {
      setStatus('warning', 'Choose a multi-edit model first.');
      return;
    }
    if (!form.prompt.trim()) {
      setStatus('warning', 'Enter a multi-edit prompt first.');
      return;
    }
    if (!images.length) {
      setStatus('warning', 'Upload or paste at least one source image first.');
      return;
    }
    appState.runtime.imagePending = true;
    appState.runtime.imageAbortController = new AbortController();
    setStatus('warning', 'Running multi-edit with Venice...');
    render();
    const payload = {
      modelId: form.modelId,
      prompt: form.prompt.trim(),
      images,
    };
    if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));
    const result = await api.multiEditImage(payload, { signal: appState.runtime.imageAbortController.signal });
    const blobUrl = URL.createObjectURL(result.data);
    const run = {
      id: createId('image'),
      kind: 'multi-edit',
      model: payload.modelId,
      prompt: payload.prompt,
      createdAt: new Date().toISOString(),
      payload,
      response: { contentType: result.contentType, size: result.data.size },
      images: [blobUrl],
      objectUrls: [blobUrl],
    };
    appState.state.history.imageRuns = upsertHistoryItem(appState.state.history.imageRuns, run, 50);
    saveState();
    setStatus('success', 'Multi-edit completed successfully.');
    render();
  } catch (error) {
    if (error?.name === 'AbortError') {
      setStatus('warning', 'Image request was stopped.');
      render();
      return;
    }
    setStatus('error', formatApiError(error));
  } finally {
    appState.runtime.imagePending = false;
    appState.runtime.imageAbortController = null;
  }
}

async function runImageUpscale() {
  try {
    const form = appState.state.forms.imageUpscale;
    if (!form.imageSource.trim()) {
      setStatus('warning', 'Add an image URL/data URL or upload an image first.');
      return;
    }
    appState.runtime.imagePending = true;
    appState.runtime.imageAbortController = new AbortController();
    setStatus('warning', 'Upscaling image with Venice...');
    render();
    const payload = {
      image: form.imageSource,
      scale: Number(form.scale),
      enhance: Boolean(form.enhance),
      enhanceCreativity: Number(form.enhanceCreativity),
      replication: Number(form.replication),
    };
    if (form.enhancePrompt.trim()) payload.enhancePrompt = form.enhancePrompt.trim();
    if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));
    const result = await api.upscaleImage(payload, { signal: appState.runtime.imageAbortController.signal });
    const blobUrl = URL.createObjectURL(result.data);
    const run = {
      id: createId('image'),
      kind: 'upscale',
      model: 'upscaler',
      prompt: payload.enhancePrompt || '',
      createdAt: new Date().toISOString(),
      payload,
      response: { contentType: result.contentType, size: result.data.size },
      images: [blobUrl],
      objectUrls: [blobUrl],
    };
    appState.state.history.imageRuns = upsertHistoryItem(appState.state.history.imageRuns, run, 50);
    saveState();
    setStatus('success', 'Upscale completed successfully.');
    render();
  } catch (error) {
    if (error?.name === 'AbortError') {
      setStatus('warning', 'Image request was stopped.');
      render();
      return;
    }
    setStatus('error', formatApiError(error));
  } finally {
    appState.runtime.imagePending = false;
    appState.runtime.imageAbortController = null;
  }
}

async function runBackgroundRemove() {
  try {
    const form = appState.state.forms.imageBackground;
    if (!form.imageSource.trim()) {
      setStatus('warning', 'Add an image URL/data URL or upload an image first.');
      return;
    }
    appState.runtime.imagePending = true;
    appState.runtime.imageAbortController = new AbortController();
    setStatus('warning', 'Removing background with Venice...');
    render();
    const payload = { image: form.imageSource };
    if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));
    const result = await api.backgroundRemove(payload, { signal: appState.runtime.imageAbortController.signal });
    const blobUrl = URL.createObjectURL(result.data);
    const run = {
      id: createId('image'),
      kind: 'background-remove',
      model: 'bria-bg-remover',
      prompt: '',
      createdAt: new Date().toISOString(),
      payload,
      response: { contentType: result.contentType, size: result.data.size },
      images: [blobUrl],
      objectUrls: [blobUrl],
    };
    appState.state.history.imageRuns = upsertHistoryItem(appState.state.history.imageRuns, run, 50);
    saveState();
    setStatus('success', 'Background removal completed successfully.');
    render();
  } catch (error) {
    if (error?.name === 'AbortError') {
      setStatus('warning', 'Image request was stopped.');
      render();
      return;
    }
    setStatus('error', formatApiError(error));
  } finally {
    appState.runtime.imagePending = false;
    appState.runtime.imageAbortController = null;
  }
}

function buildChatMessages() {
  const form = appState.state.forms.chat;
  const messages = [];
  if (form.systemPrompt.trim()) {
    messages.push({ role: 'system', content: form.systemPrompt.trim() });
  }

  const content = [];
  if (form.message.trim()) content.push({ type: 'text', text: form.message.trim() });
  splitLines(form.imageUrlsText).forEach((url) => {
    content.push({ type: 'image_url', image_url: { url } });
  });
  (form.imageAttachments || []).forEach((url) => {
    if (url) content.push({ type: 'image_url', image_url: { url } });
  });
  messages.push({ role: 'user', content: content.length === 1 && content[0].type === 'text' ? content[0].text : content });
  return messages;
}

function getActiveChatSession() {
  return appState.state.history.chatSessions.find((entry) => entry.id === appState.state.ui.activeChatSessionId) || null;
}

function buildChatMessagesWithHistory() {
  const form = appState.state.forms.chat;
  const session = getActiveChatSession();
  const messages = [];

  if (form.systemPrompt.trim()) {
    messages.push({ role: 'system', content: form.systemPrompt.trim() });
  }

  if (session?.turns?.length) {
    session.turns.forEach((turn) => {
      messages.push({ role: 'user', content: turn.userContent });
      if (turn.assistantContent) {
        messages.push({ role: 'assistant', content: turn.assistantContent });
      }
    });
  }

  const currentMessages = buildChatMessages().filter((message) => message.role !== 'system');
  return [...messages, ...currentMessages];
}

function buildChatPayload() {
  const form = appState.state.forms.chat;
  const webSearchMode = form.enableWebSearch ? 'on' : 'off';
  const payload = {
    model: form.model,
    messages: buildChatMessagesWithHistory(),
    max_completion_tokens: Number(form.maxCompletionTokens || 1024),
    venice_parameters: {
      include_venice_system_prompt: Boolean(form.includeVeniceSystemPrompt),
      strip_thinking_response: Boolean(form.stripThinking),
      enable_web_search: webSearchMode,
      enable_web_scraping: Boolean(form.enableWebScraping),
      enable_web_citations: Boolean(form.enableWebCitations),
      disable_thinking: Boolean(form.disableThinking),
    },
  };
  if (form.temperature !== '') payload.temperature = Number(form.temperature);
  if (form.topP !== '') payload.top_p = Number(form.topP);
  if (form.seed !== '') payload.seed = Number(form.seed);
  if (form.reasoningEffort) payload.reasoning_effort = form.reasoningEffort;
  if (form.rawJson.trim()) Object.assign(payload, toJsonOrNull(form.rawJson));
  return payload;
}

function createChatTurnFromForm() {
  const form = appState.state.forms.chat;
  const text = form.message.trim();
  const imageUrls = splitLines(form.imageUrlsText);
  const attachments = (form.imageAttachments || []).filter(Boolean);
  const content = [];
  if (text) content.push({ type: 'text', text });
  imageUrls.forEach((url) => content.push({ type: 'image_url', image_url: { url } }));
  attachments.forEach((url) => content.push({ type: 'image_url', image_url: { url } }));

  return {
    id: createId('turn'),
    createdAt: new Date().toISOString(),
    userText: text,
    userImageUrls: imageUrls,
    userAttachments: attachments,
    userAttachmentNames: [...(form.imageAttachmentNames || [])],
    userContent: content.length === 1 && content[0].type === 'text' ? content[0].text : content,
    assistantContent: '',
    finishReason: '',
    response: null,
    streaming: true,
  };
}

function ensureActiveChatSession() {
  let session = getActiveChatSession();
  if (session) return session;

  session = {
    id: createId('chat_session'),
    model: appState.state.forms.chat.model,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    turns: [],
  };
  appState.state.history.chatSessions = upsertHistoryItem(appState.state.history.chatSessions, session, 50);
  appState.state.ui.activeChatSessionId = session.id;
  appState.state.ui.activeChatId = session.id;
  return session;
}

function startNewChatSession() {
  appState.state.ui.activeChatSessionId = '';
  appState.state.ui.activeChatId = '';
  resetChatComposer();
  saveState();
  render();
}

function resetChatComposer() {
  appState.state.forms.chat.message = '';
  appState.state.forms.chat.imageUrlsText = '';
  appState.state.forms.chat.imageAttachments = [];
  appState.state.forms.chat.imageAttachmentNames = [];
}

function stopChatStream() {
  if (appState.runtime.chatAbortController) {
    appState.runtime.chatAbortController.abort();
  }
}

async function runChat() {
  try {
    const form = appState.state.forms.chat;
    const hasImageUrls = splitLines(form.imageUrlsText).length > 0;
    const hasImageAttachments = (form.imageAttachments || []).length > 0;
    if (!form.model) {
      setStatus('warning', 'Choose a chat model first.');
      return;
    }
    if (!form.message.trim() && !hasImageUrls && !hasImageAttachments) {
      setStatus('warning', 'Enter a chat message or attach at least one image first.');
      return;
    }

    const session = ensureActiveChatSession();
    session.model = form.model;
    session.updatedAt = new Date().toISOString();
    const turn = createChatTurnFromForm();
    session.turns = [...(session.turns || []), turn];
    const payload = buildChatPayload();
    const abortController = new AbortController();
    appState.runtime.chatAbortController = abortController;
    appState.runtime.chatStreaming = true;
    appState.runtime.chatPendingSessionId = session.id;
    resetChatComposer();
    saveState();
    setStatus('warning', 'Sending chat request to Venice...');
    render();

    let streamedContent = '';
    let finalChunk = null;
    await api.streamChatCompletion(payload, {
      signal: abortController.signal,
      onChunk(chunk) {
        finalChunk = chunk;
        const delta = chunk.choices?.[0]?.delta?.content || '';
        if (delta) {
          streamedContent += delta;
          turn.assistantContent = streamedContent;
          turn.response = chunk;
          saveState();
          render();
        }
      },
    });

    turn.assistantContent = streamedContent;
    turn.finishReason = finalChunk?.choices?.[0]?.finish_reason || 'stop';
    turn.response = finalChunk;
    turn.streaming = false;
    session.updatedAt = new Date().toISOString();
    appState.runtime.currentResponse = finalChunk;
    appState.runtime.chatAbortController = null;
    appState.runtime.chatStreaming = false;
    appState.runtime.chatPendingSessionId = '';
    saveState();
    setStatus('success', `Chat completion finished with reason: ${turn.finishReason || 'unknown'}.`);
    render();
  } catch (error) {
    const session = getActiveChatSession();
    const turn = session?.turns?.at(-1);
    if (error?.name === 'AbortError') {
      if (turn) turn.streaming = false;
      appState.runtime.chatAbortController = null;
      appState.runtime.chatStreaming = false;
      appState.runtime.chatPendingSessionId = '';
      saveState();
      setStatus('warning', 'Chat response was stopped.');
      render();
      return;
    }
    if (turn) turn.streaming = false;
    appState.runtime.chatAbortController = null;
    appState.runtime.chatStreaming = false;
    appState.runtime.chatPendingSessionId = '';
    saveState();
    setStatus('error', formatApiError(error));
    render();
  }
}

function bindInputHandlers() {
  document.querySelectorAll('[data-path]').forEach((element) => {
    const eventName = element.type === 'checkbox' ? 'change' : 'input';
    element.addEventListener(eventName, (event) => {
      const path = event.currentTarget.dataset.path;
      const target = event.currentTarget;
      const parts = path.split('.');
      let cursor = appState.state;
      for (let index = 0; index < parts.length - 1; index += 1) {
        cursor = cursor[parts[index]];
      }
      cursor[parts.at(-1)] = target.type === 'checkbox' ? target.checked : target.value;
      syncStateAfterInput(path, target);
      saveState();
      if (shouldRenderAfterInput(path)) render();
    });
  });

  document.querySelectorAll('[data-upload-target]').forEach((input) => {
    input.addEventListener('change', async (event) => {
      const target = event.currentTarget.dataset.uploadTarget;
      const nameTarget = event.currentTarget.dataset.uploadNameTarget;
      const file = event.currentTarget.files?.[0];
      if (!file) return;
      const dataUrl = await fileToDataUrl(file);
      setDeepValue(target, dataUrl);
      if (nameTarget) setDeepValue(nameTarget, file.name);
      saveState();
      setStatus('success', `Loaded ${file.name} into local form state.`);
      render();
    });
  });

  document.querySelectorAll('[data-upload-multi]').forEach((input) => {
    input.addEventListener('change', async (event) => {
      const targets = (event.currentTarget.dataset.uploadMulti || '').split(',');
      const names = (event.currentTarget.dataset.uploadMultiNames || '').split(',');
      const files = await filesToDataUrls(event.currentTarget.files);
      files.slice(0, targets.length).forEach((file, index) => {
        setDeepValue(targets[index], file.dataUrl);
        if (names[index]) setDeepValue(names[index], file.name);
      });
      saveState();
      setStatus('success', `Loaded ${files.length} image(s) into multi-edit form state.`);
      render();
    });
  });

  document.querySelectorAll('[data-upload-chat-images]').forEach((input) => {
    input.addEventListener('change', async (event) => {
      const files = await filesToDataUrls(event.currentTarget.files);
      if (!files.length) return;
      const form = appState.state.forms.chat;
      form.imageAttachments = [...(form.imageAttachments || []), ...files.map((file) => file.dataUrl)];
      form.imageAttachmentNames = [...(form.imageAttachmentNames || []), ...files.map((file) => file.name)];
      saveState();
      setStatus('success', `Loaded ${files.length} chat image attachment(s).`);
      render();
    });
  });

  document.querySelectorAll('[data-paste-upload-target]').forEach((element) => {
    element.addEventListener('paste', async (event) => {
      const imageItem = clipboardImageItems(event)[0];
      if (!imageItem) return;
      const file = imageItem.getAsFile();
      if (!file) return;
      event.preventDefault();
      const target = element.dataset.pasteUploadTarget;
      const nameTarget = element.dataset.pasteUploadNameTarget;
      await assignPastedImageToTarget(file, target, nameTarget);
      saveState();
      setStatus('success', 'Loaded pasted image into local form state.');
      render();
    });
  });

  document.querySelectorAll('[data-paste-chat-images]').forEach((element) => {
    element.addEventListener('paste', async (event) => {
      const imageItems = clipboardImageItems(event);
      if (!imageItems.length) return;
      event.preventDefault();
      const files = imageItems.map((item) => item.getAsFile()).filter(Boolean);
      const resolved = [];
      for (const file of files) {
        resolved.push({
          name: file.name || `pasted-image-${resolved.length + 1}.${file.type.split('/')[1] || 'png'}`,
          dataUrl: await fileToDataUrl(file),
        });
      }
      const form = appState.state.forms.chat;
      form.imageAttachments = [...(form.imageAttachments || []), ...resolved.map((file) => file.dataUrl)];
      form.imageAttachmentNames = [...(form.imageAttachmentNames || []), ...resolved.map((file) => file.name)];
      saveState();
      setStatus('success', `Loaded ${resolved.length} pasted chat image attachment(s).`);
      render();
    });
  });

  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', handleAction);
  });
}

function setDeepValue(path, value) {
  const parts = path.split('.');
  let cursor = appState.state;
  for (let index = 0; index < parts.length - 1; index += 1) {
    cursor = cursor[parts[index]];
  }
  cursor[parts.at(-1)] = value;
}

async function handleAction(event) {
  const action = event.currentTarget.dataset.action;
  const id = event.currentTarget.dataset.id;

  if (action === 'nav') {
    appState.state.ui.activeView = id;
    saveState();
    render();
    return;
  }
  if (action === 'image-tab') {
    appState.state.ui.activeImageTool = id;
    saveState();
    render();
    return;
  }
  if (action === 'toggle-inspector') {
    appState.state.ui.inspectorOpen = !appState.state.ui.inspectorOpen;
    saveState();
    render();
    return;
  }
  if (action === 'open-chat-image-url-modal') {
    appState.state.ui.chatImageUrlModalOpen = true;
    saveState();
    render();
    return;
  }
  if (action === 'close-chat-image-url-modal') {
    appState.state.ui.chatImageUrlModalOpen = false;
    appState.state.ui.chatImageUrlDraft = '';
    saveState();
    render();
    return;
  }
  if (action === 'add-chat-image-url') {
    const value = (appState.state.ui.chatImageUrlDraft || '').trim();
    if (!value) {
      setStatus('warning', 'Paste an image URL or data URL first.');
      return;
    }
    appState.state.forms.chat.imageUrlsText = [appState.state.forms.chat.imageUrlsText, value].filter(Boolean).join('\n');
    appState.state.ui.chatImageUrlModalOpen = false;
    appState.state.ui.chatImageUrlDraft = '';
    saveState();
    render();
    return;
  }
  if (action === 'close-inspector') {
    appState.state.ui.inspectorOpen = false;
    saveState();
    render();
    return;
  }
  if (action === 'refresh-catalog') return refreshCatalog();
  if (action === 'quote-video') return quoteVideo();
  if (action === 'queue-video') return queueVideo();
  if (action === 'poll-video') return pollVideoJob(id);
  if (action === 'cleanup-video') return completeVideo(id);
  if (action === 'remove-video-history') {
    clearScheduledPoll(id);
    appState.state.history.videoJobs = removeHistoryItem(appState.state.history.videoJobs, id);
    saveState();
    render();
    return;
  }
  if (action === 'run-image-generate') return runImageGenerate();
  if (action === 'run-image-edit') return runImageEdit();
  if (action === 'run-image-multi') return runImageMultiEdit();
  if (action === 'run-image-upscale') return runImageUpscale();
  if (action === 'run-image-background') return runBackgroundRemove();
  if (action === 'stop-image') {
    stopImageRequest();
    return;
  }
  if (action === 'run-chat') return runChat();
  if (action === 'new-chat') {
    startNewChatSession();
    return;
  }
  if (action === 'stop-chat') {
    stopChatStream();
    return;
  }
  if (action === 'open-chat') {
    appState.state.ui.activeChatId = id;
    appState.state.ui.activeChatSessionId = id;
    saveState();
    render();
    return;
  }
  if (action === 'remove-chat-history') {
    appState.state.history.chatSessions = removeHistoryItem(appState.state.history.chatSessions, id);
    if (appState.state.ui.activeChatId === id) appState.state.ui.activeChatId = '';
    saveState();
    render();
    return;
  }
  if (action === 'remove-chat-attachment') {
    const index = Number(id);
    appState.state.forms.chat.imageAttachments = (appState.state.forms.chat.imageAttachments || []).filter((_, itemIndex) => itemIndex !== index);
    appState.state.forms.chat.imageAttachmentNames = (appState.state.forms.chat.imageAttachmentNames || []).filter((_, itemIndex) => itemIndex !== index);
    saveState();
    render();
    return;
  }
  if (action === 'clear-chat-attachments') {
    appState.state.forms.chat.imageAttachments = [];
    appState.state.forms.chat.imageAttachmentNames = [];
    saveState();
    render();
    return;
  }
  if (action === 'remove-image-history') {
    appState.state.history.imageRuns = removeHistoryItem(appState.state.history.imageRuns, id);
    saveState();
    render();
    return;
  }
  if (action === 'download-json') {
    downloadText(`venice-studio-state-${Date.now()}.json`, JSON.stringify(appState.state, null, 2));
    return;
  }
  if (action === 'reset-state') {
    Object.assign(appState.state, createDefaultState());
    saveState();
    setStatus('warning', 'Local state was reset.');
    render();
    return;
  }
  if (action === 'download-video') {
    const item = appState.state.history.videoJobs.find((entry) => entry.id === id);
    if (!item?.downloadUrl) return;
    const link = document.createElement('a');
    link.href = item.downloadUrl;
    link.download = `${item.model}-${item.queueId}.mp4`;
    document.body.append(link);
    link.click();
    link.remove();
    return;
  }
  if (action === 'download-image') {
    const [runId, imageIndex] = id.split(':');
    const run = appState.state.history.imageRuns.find((entry) => entry.id === runId);
    const url = run?.images?.[Number(imageIndex)];
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = `${run.kind}-${run.model}-${Number(imageIndex) + 1}.png`;
    document.body.append(link);
    link.click();
    link.remove();
  }
}

function renderNavButton(id, label, description) {
  const active = appState.state.ui.activeView === id ? 'active' : '';
  return `<button class="nav-button ${active}" data-action="nav" data-id="${id}"><strong>${label}</strong><span>${description}</span></button>`;
}

function renderSidebar() {
  return `
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">V</div>
        <div class="brand-copy">
          <h1>Venice API Studio</h1>
          <p>Static API-key workspace</p>
        </div>
      </div>
      <div class="nav-group">
        ${renderNavButton('video', 'Video', 'Quote, queue, poll, preview, clean up')}
        ${renderNavButton('image', 'Image', 'Generate, edit, upscale, remove background')}
        ${renderNavButton('chat', 'Chat', 'Model picker, prompts, search toggles')}
        ${renderNavButton('models', 'Models', 'Live Venice catalog browser')}
        ${renderNavButton('docs', 'Docs', 'Embedded API summary and limits')}
        ${renderNavButton('settings', 'Settings', 'API key, persistence, export/reset')}
      </div>
      <div class="sidebar-section panel">
        <h3>Connection</h3>
        <div class="field">
          <label>API key</label>
          <input type="password" placeholder="Paste Venice API key" data-path="apiKey" value="${escapeHtml(appState.state.apiKey)}" />
        </div>
        <div class="button-row">
          <button class="btn primary" data-action="refresh-catalog">Load live catalog</button>
        </div>
        <div class="tiny muted">Catalog status: ${appState.catalog.loading ? 'loading…' : appState.catalog.lastLoadedAt ? `loaded ${escapeHtml(formatDateTime(appState.catalog.lastLoadedAt))}` : 'not loaded yet'}</div>
      </div>
      <div class="sidebar-section panel">
        <h3>Live catalog</h3>
        <div class="pill-row">
          <span class="pill">All models: ${appState.catalog.models.length}</span>
          <span class="pill">Video: ${getModelsByType('video').length}</span>
          <span class="pill">Image: ${getModelsByType('image').length}</span>
          <span class="pill">Text: ${getModelsByType('text').length}</span>
        </div>
      </div>
    </aside>
  `;
}

function renderHero() {
  const meta = VIEW_META[appState.state.ui.activeView];
  return `
    <div class="hero panel">
      <div>
        <h2>${meta.title}</h2>
        <p>${meta.description}</p>
      </div>
      <div class="hero-actions">
        <button class="btn" data-action="toggle-inspector">${appState.state.ui.inspectorOpen ? 'Hide inspector' : 'Show inspector'}</button>
        <button class="btn" data-action="refresh-catalog">Refresh catalog</button>
        <button class="btn" data-action="nav" data-id="docs">Open docs</button>
      </div>
    </div>
  `;
}

function renderStatus() {
  const { kind, text } = appState.runtime.status;
  return `<div class="status-banner ${kind}">${escapeHtml(text)}</div>`;
}

function optionList(items, selected, getValue = (item) => item.id, getLabel = (item) => item.model_spec?.name || item.id) {
  const labelCounts = items.reduce((counts, item) => {
    const label = getLabel(item);
    counts[label] = (counts[label] || 0) + 1;
    return counts;
  }, {});

  return items.map((item) => {
    const value = getValue(item);
    const baseLabel = getLabel(item);
    const modelType = item.model_spec?.constraints?.model_type;
    const label =
      labelCounts[baseLabel] > 1
        ? `${baseLabel} (${modelType || value})`
        : baseLabel;
    return `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
}

function renderCompactSourceInput(config) {
  const { title, description, value, uploadTarget, uploadNameTarget, accept, placeholder, pasteTarget } = config;
  const hasValue = Boolean(value?.trim?.());
  return `
    <div class="compact-source-card">
      <div>
        <h4>${escapeHtml(title)}</h4>
        <p>${escapeHtml(description)}</p>
      </div>
      <div class="compact-source-actions">
        <div class="field compact-textarea-field" ${pasteTarget ? `data-paste-upload-target="${escapeHtml(pasteTarget)}" data-paste-upload-name-target="${escapeHtml(uploadNameTarget)}"` : ''}>
          <textarea data-path="${escapeHtml(uploadTarget)}" placeholder="${escapeHtml(placeholder || '')}">${escapeHtml(value || '')}</textarea>
        </div>
        <div class="button-row">
          <label class="btn ghost file-btn">
            Upload
            <input type="file" accept="${escapeHtml(accept)}" data-upload-target="${escapeHtml(uploadTarget)}" data-upload-name-target="${escapeHtml(uploadNameTarget)}" />
          </label>
          ${hasValue ? `<span class="pill good">Attached</span>` : '<span class="pill">Optional</span>'}
        </div>
      </div>
    </div>
  `;
}

function clipboardImageItems(event) {
  return Array.from(event.clipboardData?.items || []).filter((item) => item.type?.startsWith('image/'));
}

async function assignPastedImageToTarget(file, targetPath, nameTargetPath) {
  const dataUrl = await fileToDataUrl(file);
  setDeepValue(targetPath, dataUrl);
  if (nameTargetPath) {
    setDeepValue(nameTargetPath, file.name || `pasted-image.${file.type.split('/')[1] || 'png'}`);
  }
}

function renderVideoView() {
  const form = appState.state.forms.video;
  const models = getVideoModelsByGenerationType(form.generationType);
  const selectedModel = getModelById(form.model);
  const constraints = selectedModel?.model_spec?.constraints || {};
  const durations = constraints.durations || [];
  const resolutions = constraints.resolutions || [];
  const aspectRatios = constraints.aspect_ratios || [];
  const needsReferenceImage = form.generationType === 'image-to-video';
  const supportsAudioToggle = Boolean(constraints.audio && constraints.audio_configurable);
  const hasFixedAudio = Boolean(constraints.audio && !constraints.audio_configurable);
  const supportsAudioInput = Boolean(constraints.audio_input);
  const supportsVideoInput = Boolean(constraints.video_input);
  const supportsResolution = resolutions.length > 0;
  const workflowLabel = form.generationType === 'image-to-video' ? 'Image to video' : 'Text to video';

  return `
    <div class="grid">
      <div class="kpis">
        <div class="kpi"><div class="muted tiny">Video models</div><div class="value">${models.length}</div></div>
        <div class="kpi"><div class="muted tiny">Auto-poll</div><div class="value">${appState.state.settings.autoPollVideoJobs ? 'On' : 'Off'}</div></div>
        <div class="kpi"><div class="muted tiny">History jobs</div><div class="value">${appState.state.history.videoJobs.length}</div></div>
        <div class="kpi"><div class="muted tiny">Workflow</div><div class="value">${escapeHtml(workflowLabel)}</div></div>
      </div>

      <div class="panel">
        <div class="card capability-card" style="margin-bottom:16px;">
          <h3>Selected model capabilities</h3>
          <p>${needsReferenceImage ? 'Image-to-video requires a reference image. The form only shows inputs this model can actually use.' : 'Text-to-video keeps the surface clean and reveals only model-supported inputs and overrides.'}</p>
          <div class="pill-row">
            <span class="pill">Type: ${escapeHtml(constraints.model_type || 'n/a')}</span>
            <span class="pill ${constraints.audio ? 'good' : ''}">Audio output: ${constraints.audio ? 'supported' : 'not supported'}</span>
            ${supportsAudioToggle ? '<span class="pill good">Audio toggle</span>' : ''}
            ${hasFixedAudio ? '<span class="pill good">Audio fixed by model</span>' : ''}
            ${supportsAudioInput ? '<span class="pill good">Audio input</span>' : ''}
            ${supportsVideoInput ? '<span class="pill good">Video input</span>' : ''}
            ${needsReferenceImage ? `<span class="pill ${form.imageSource ? 'good' : 'warn'}">Reference image ${form.imageSource ? 'attached' : 'required'}</span>` : ''}
          </div>
        </div>
        <div class="form-grid">
          <div class="form-grid columns-3">
            <div class="field"><label>Type</label><select data-path="forms.video.generationType"><option value="text-to-video" ${form.generationType === 'text-to-video' ? 'selected' : ''}>Text to video</option><option value="image-to-video" ${form.generationType === 'image-to-video' ? 'selected' : ''}>Image to video</option></select></div>
            <div class="field"><label>Model</label><select data-path="forms.video.model">${optionList(models, form.model)}</select></div>
            <div class="field"><label>Duration</label><select data-path="forms.video.duration">${durations.map((value) => `<option value="${value}" ${form.duration === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>
          </div>
          <div class="form-grid ${(supportsResolution ? 1 : 0) + (aspectRatios.length ? 1 : 0) + (supportsAudioToggle ? 1 : 0) >= 3 ? 'columns-3' : (supportsResolution ? 1 : 0) + (aspectRatios.length ? 1 : 0) + (supportsAudioToggle ? 1 : 0) === 2 ? 'columns-2' : 'columns-1'}">
            ${supportsResolution ? `<div class="field"><label>Resolution</label><select data-path="forms.video.resolution">${resolutions.map((value) => `<option value="${value}" ${form.resolution === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>` : ''}
            ${aspectRatios.length ? `<div class="field"><label>Aspect ratio</label><select data-path="forms.video.aspectRatio">${aspectRatios.map((value) => `<option value="${value}" ${form.aspectRatio === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>` : ''}
            ${supportsAudioToggle ? `<label class="check-row"><input type="checkbox" data-path="forms.video.audio" ${form.audio ? 'checked' : ''} /> Generate audio</label>` : ''}
          </div>
          ${hasFixedAudio ? '<div class="inline-note">This model handles audio automatically, so there is no audio toggle.</div>' : ''}
          <div class="field"><label>Prompt</label><textarea data-path="forms.video.prompt" placeholder="Describe the video you want to generate">${escapeHtml(form.prompt)}</textarea></div>
          <div class="field"><label>Negative prompt</label><textarea data-path="forms.video.negativePrompt">${escapeHtml(form.negativePrompt)}</textarea></div>
          ${(needsReferenceImage || supportsAudioInput || supportsVideoInput) ? `
            <div class="grid cols-2">
              ${needsReferenceImage ? renderCompactSourceInput({
                title: 'Reference image',
                description: 'Required for image-to-video.',
                value: form.imageSource,
                uploadTarget: 'forms.video.imageSource',
                uploadNameTarget: 'forms.video.imageSourceName',
                pasteTarget: 'forms.video.imageSource',
                accept: 'image/*',
                placeholder: 'Paste a URL/data URL or upload an image.',
              }) : ''}
              ${supportsAudioInput ? renderCompactSourceInput({
                title: 'Reference audio',
                description: 'Optional audio input supported by this model.',
                value: form.audioSource,
                uploadTarget: 'forms.video.audioSource',
                uploadNameTarget: 'forms.video.audioSourceName',
                accept: 'audio/*',
                placeholder: 'Paste an audio URL/data URL or upload audio.',
              }) : ''}
              ${supportsVideoInput ? renderCompactSourceInput({
                title: 'Reference video',
                description: 'Optional video input supported by this model.',
                value: form.videoSource,
                uploadTarget: 'forms.video.videoSource',
                uploadNameTarget: 'forms.video.videoSourceName',
                accept: 'video/*',
                placeholder: 'Paste a video URL/data URL or upload a video.',
              }) : ''}
            </div>` : ''}
          <details class="details-card">
            <summary>Advanced payload fields</summary>
            <div class="details-body form-grid">
              ${needsReferenceImage ? `
                <div class="grid cols-2">
                  <div class="field"><label>End image URL/data URL</label><textarea data-path="forms.video.endImageSource">${escapeHtml(form.endImageSource)}</textarea></div>
                  <div class="field"><label>Upload end image</label><input type="file" accept="image/*" data-upload-target="forms.video.endImageSource" data-upload-name-target="forms.video.endImageSourceName" /></div>
                </div>
                <div class="grid cols-2">
                  <div class="field"><label>Reference images (one per line)</label><textarea data-path="forms.video.referenceImagesText">${escapeHtml(form.referenceImagesText)}</textarea></div>
                  <div class="field"><label>Scene images (one per line)</label><textarea data-path="forms.video.sceneImagesText">${escapeHtml(form.sceneImagesText)}</textarea></div>
                </div>
                <div class="field"><label>Elements JSON</label><textarea data-path="forms.video.elementsJson" placeholder='[{"frontal_image_url":"data:image/png;base64,..."}]'>${escapeHtml(form.elementsJson)}</textarea></div>` : '<div class="inline-note">No image-specific advanced fields are needed for this type.</div>'}
              <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.video.rawJson" placeholder='{"custom_field":"value"}'>${escapeHtml(form.rawJson)}</textarea></div>
            </div>
          </details>
          <div class="button-row">
            <button class="btn" data-action="quote-video">Get quote</button>
            <button class="btn primary" data-action="queue-video">Queue video</button>
          </div>
        </div>
      </div>

      <div class="panel">
        <h3>Recent video jobs</h3>
        <div class="list">
          ${appState.state.history.videoJobs.length ? appState.state.history.videoJobs.map((item) => `
            <div class="history-item">
              <h4>${escapeHtml(item.model)} · ${escapeHtml(item.queueId)}</h4>
              <div class="pill-row">
                <span class="pill ${item.status === 'COMPLETED' ? 'good' : item.status === 'ERROR' ? 'bad' : 'warn'}">${escapeHtml(item.status)}</span>
                <span class="pill">${escapeHtml(formatDateTime(item.createdAt))}</span>
                <span class="pill">${escapeHtml(truncate(item.prompt, 70))}</span>
              </div>
              ${item.lastResponse ? renderVideoStatusSummary(item) : ''}
              ${item.downloadUrl ? `<div class="media-card video-preview-card"><video src="${item.downloadUrl}" controls playsinline></video></div>` : ''}
              ${item.lastResponse ? `<details class="details-card"><summary>Raw status payload</summary><div class="details-body"><pre class="output-box">${escapeHtml(JSON.stringify(item.lastResponse, null, 2))}</pre></div></details>` : ''}
              <div class="button-row">
                <button class="btn" data-action="poll-video" data-id="${item.id}">Poll</button>
                ${item.downloadUrl ? `<button class="btn success" data-action="download-video" data-id="${item.id}">Download</button>` : ''}
                <button class="btn ghost" data-action="cleanup-video" data-id="${item.id}">Cleanup</button>
                <button class="btn danger" data-action="remove-video-history" data-id="${item.id}">Remove</button>
              </div>
            </div>
          `).join('') : '<div class="empty-state">No video jobs yet.</div>'}
        </div>
      </div>
    </div>
  `;
}

function renderImageGenerate() {
  const form = appState.state.forms.imageGenerate;
  const models = getImageModels();
  const selectedModel = getModelById(form.model);
  const constraints = selectedModel?.model_spec?.constraints || {};
  const ratios = constraints.aspectRatios || [];
  const resolutions = constraints.resolutions || [];
  return `
    <div class="panel">
      <div class="form-grid">
        <div class="form-grid columns-3">
          <div class="field"><label>Model</label><select data-path="forms.imageGenerate.model">${optionList(models, form.model)}</select></div>
          <div class="field"><label>Format</label><select data-path="forms.imageGenerate.format"><option value="webp" ${form.format === 'webp' ? 'selected' : ''}>webp</option><option value="png" ${form.format === 'png' ? 'selected' : ''}>png</option><option value="jpeg" ${form.format === 'jpeg' ? 'selected' : ''}>jpeg</option></select></div>
          <div class="field"><label>Variants</label><select data-path="forms.imageGenerate.variants">${[1,2,3,4].map((n) => `<option value="${n}" ${String(n) === form.variants ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label>Prompt</label><textarea data-path="forms.imageGenerate.prompt">${escapeHtml(form.prompt)}</textarea></div>
        <div class="field"><label>Negative prompt</label><textarea data-path="forms.imageGenerate.negativePrompt">${escapeHtml(form.negativePrompt)}</textarea></div>
        <details class="details-card">
          <summary>Look and layout</summary>
          <div class="details-body form-grid">
            <div class="form-grid columns-3">
              <div class="field"><label>Style preset</label><select data-path="forms.imageGenerate.stylePreset"><option value="">None</option>${appState.catalog.imageStyles.map((style) => `<option value="${escapeHtml(style)}" ${form.stylePreset === style ? 'selected' : ''}>${escapeHtml(style)}</option>`).join('')}</select></div>
              <div class="field"><label>Aspect ratio</label><select data-path="forms.imageGenerate.aspectRatio"><option value="">Model default</option>${ratios.map((ratio) => `<option value="${ratio}" ${form.aspectRatio === ratio ? 'selected' : ''}>${ratio}</option>`).join('')}</select></div>
              <div class="field"><label>Resolution</label><select data-path="forms.imageGenerate.resolution"><option value="">Model default</option>${resolutions.map((value) => `<option value="${value}" ${form.resolution === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>
            </div>
            <div class="form-grid columns-2">
              <div class="field"><label>Width</label><input data-path="forms.imageGenerate.width" value="${escapeHtml(form.width)}" /></div>
              <div class="field"><label>Height</label><input data-path="forms.imageGenerate.height" value="${escapeHtml(form.height)}" /></div>
            </div>
          </div>
        </details>
        <details class="details-card">
          <summary>Generation controls</summary>
          <div class="details-body form-grid">
            <div class="form-grid columns-3">
              <div class="field"><label>CFG scale</label><input data-path="forms.imageGenerate.cfgScale" value="${escapeHtml(form.cfgScale)}" /></div>
              <div class="field"><label>Steps</label><input data-path="forms.imageGenerate.steps" value="${escapeHtml(form.steps)}" /></div>
              <div class="field"><label>Seed</label><input data-path="forms.imageGenerate.seed" value="${escapeHtml(form.seed)}" /></div>
            </div>
            <div class="grid cols-2">
              <label class="check-row"><input type="checkbox" data-path="forms.imageGenerate.safeMode" ${form.safeMode ? 'checked' : ''} /> Safe mode</label>
              <label class="check-row"><input type="checkbox" data-path="forms.imageGenerate.hideWatermark" ${form.hideWatermark ? 'checked' : ''} /> Hide watermark</label>
              <label class="check-row"><input type="checkbox" data-path="forms.imageGenerate.embedExifMetadata" ${form.embedExifMetadata ? 'checked' : ''} /> Embed EXIF metadata</label>
              <label class="check-row"><input type="checkbox" data-path="forms.imageGenerate.enableWebSearch" ${form.enableWebSearch ? 'checked' : ''} /> Enable web search</label>
            </div>
          </div>
        </details>
        <details class="details-card">
          <summary>Advanced payload override</summary>
          <div class="details-body form-grid">
            <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.imageGenerate.rawJson">${escapeHtml(form.rawJson)}</textarea></div>
          </div>
        </details>
        <div class="button-row">
          ${appState.runtime.imagePending ? '<span class="pill warn">Request in progress...</span>' : ''}
          ${appState.runtime.imagePending ? '<button class="btn danger" data-action="stop-image">Stop</button>' : ''}
          <button class="btn primary" data-action="run-image-generate">Generate image</button>
        </div>
      </div>
    </div>
  `;
}

function renderImageEdit() {
  const form = appState.state.forms.imageEdit;
  const models = getInpaintModels();
  return `
    <div class="panel">
      <div class="form-grid">
        <div class="form-grid columns-2">
          <div class="field"><label>Model</label><select data-path="forms.imageEdit.modelId">${optionList(models, form.modelId, (item) => item.id, (item) => item.model_spec?.name || item.id)}</select></div>
          <div class="field"><label>Aspect ratio</label><input data-path="forms.imageEdit.aspectRatio" value="${escapeHtml(form.aspectRatio)}" /></div>
        </div>
        <div class="field"><label>Prompt</label><textarea data-path="forms.imageEdit.prompt">${escapeHtml(form.prompt)}</textarea></div>
        <div class="field" data-paste-upload-target="forms.imageEdit.imageSource" data-paste-upload-name-target="forms.imageEdit.imageSourceName"><label>Image URL/data URL</label><textarea data-path="forms.imageEdit.imageSource">${escapeHtml(form.imageSource)}</textarea></div>
        <div class="field"><label>Upload image</label><input type="file" accept="image/*" data-upload-target="forms.imageEdit.imageSource" data-upload-name-target="forms.imageEdit.imageSourceName" /></div>
        <details class="details-card">
          <summary>Advanced payload override</summary>
          <div class="details-body form-grid">
            <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.imageEdit.rawJson">${escapeHtml(form.rawJson)}</textarea></div>
          </div>
        </details>
        <div class="button-row">${appState.runtime.imagePending ? '<span class="pill warn">Request in progress...</span>' : ''}${appState.runtime.imagePending ? '<button class="btn danger" data-action="stop-image">Stop</button>' : ''}<button class="btn primary" data-action="run-image-edit">Run edit</button></div>
      </div>
    </div>
  `;
}

function renderImageMulti() {
  const form = appState.state.forms.imageMultiEdit;
  const models = getInpaintModels();
  return `
    <div class="panel">
      <div class="form-grid">
        <div class="field"><label>Model</label><select data-path="forms.imageMultiEdit.modelId">${optionList(models, form.modelId, (item) => item.id, (item) => item.model_spec?.name || item.id)}</select></div>
        <div class="field"><label>Prompt</label><textarea data-path="forms.imageMultiEdit.prompt">${escapeHtml(form.prompt)}</textarea></div>
        <div class="grid cols-3">
          <div class="field" data-paste-upload-target="forms.imageMultiEdit.imageOne" data-paste-upload-name-target="forms.imageMultiEdit.imageOneName"><label>Image 1</label><textarea data-path="forms.imageMultiEdit.imageOne">${escapeHtml(form.imageOne)}</textarea></div>
          <div class="field" data-paste-upload-target="forms.imageMultiEdit.imageTwo" data-paste-upload-name-target="forms.imageMultiEdit.imageTwoName"><label>Image 2</label><textarea data-path="forms.imageMultiEdit.imageTwo">${escapeHtml(form.imageTwo)}</textarea></div>
          <div class="field" data-paste-upload-target="forms.imageMultiEdit.imageThree" data-paste-upload-name-target="forms.imageMultiEdit.imageThreeName"><label>Image 3</label><textarea data-path="forms.imageMultiEdit.imageThree">${escapeHtml(form.imageThree)}</textarea></div>
        </div>
        <div class="field"><label>Upload up to 3 images</label><input type="file" accept="image/*" multiple data-upload-multi="forms.imageMultiEdit.imageOne,forms.imageMultiEdit.imageTwo,forms.imageMultiEdit.imageThree" data-upload-multi-names="forms.imageMultiEdit.imageOneName,forms.imageMultiEdit.imageTwoName,forms.imageMultiEdit.imageThreeName" /></div>
        <details class="details-card">
          <summary>Advanced payload override</summary>
          <div class="details-body form-grid">
            <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.imageMultiEdit.rawJson">${escapeHtml(form.rawJson)}</textarea></div>
          </div>
        </details>
        <div class="button-row">${appState.runtime.imagePending ? '<span class="pill warn">Request in progress...</span>' : ''}${appState.runtime.imagePending ? '<button class="btn danger" data-action="stop-image">Stop</button>' : ''}<button class="btn primary" data-action="run-image-multi">Run multi-edit</button></div>
      </div>
    </div>
  `;
}

function renderImageUpscale() {
  const form = appState.state.forms.imageUpscale;
  return `
    <div class="panel">
      <div class="form-grid">
        <div class="field" data-paste-upload-target="forms.imageUpscale.imageSource" data-paste-upload-name-target="forms.imageUpscale.imageSourceName"><label>Image URL/data URL</label><textarea data-path="forms.imageUpscale.imageSource">${escapeHtml(form.imageSource)}</textarea></div>
        <div class="field"><label>Upload image</label><input type="file" accept="image/*" data-upload-target="forms.imageUpscale.imageSource" data-upload-name-target="forms.imageUpscale.imageSourceName" /></div>
        <div class="form-grid columns-2">
          <div class="field"><label>Scale</label><input data-path="forms.imageUpscale.scale" value="${escapeHtml(form.scale)}" /></div>
          <div class="field"><label>Replication</label><input data-path="forms.imageUpscale.replication" value="${escapeHtml(form.replication)}" /></div>
        </div>
        <label class="check-row"><input type="checkbox" data-path="forms.imageUpscale.enhance" ${form.enhance ? 'checked' : ''} /> Enhance during upscale</label>
        <div class="form-grid columns-2">
          <div class="field"><label>Enhance creativity</label><input data-path="forms.imageUpscale.enhanceCreativity" value="${escapeHtml(form.enhanceCreativity)}" /></div>
          <div class="field"><label>Enhance prompt</label><input data-path="forms.imageUpscale.enhancePrompt" value="${escapeHtml(form.enhancePrompt)}" /></div>
        </div>
        <details class="details-card">
          <summary>Advanced payload override</summary>
          <div class="details-body form-grid">
            <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.imageUpscale.rawJson">${escapeHtml(form.rawJson)}</textarea></div>
          </div>
        </details>
        <div class="button-row">${appState.runtime.imagePending ? '<span class="pill warn">Request in progress...</span>' : ''}${appState.runtime.imagePending ? '<button class="btn danger" data-action="stop-image">Stop</button>' : ''}<button class="btn primary" data-action="run-image-upscale">Run upscale</button></div>
      </div>
    </div>
  `;
}

function renderImageBackground() {
  const form = appState.state.forms.imageBackground;
  return `
    <div class="panel">
      <div class="form-grid">
        <div class="field" data-paste-upload-target="forms.imageBackground.imageSource" data-paste-upload-name-target="forms.imageBackground.imageSourceName"><label>Image URL/data URL</label><textarea data-path="forms.imageBackground.imageSource">${escapeHtml(form.imageSource)}</textarea></div>
        <div class="field"><label>Upload image</label><input type="file" accept="image/*" data-upload-target="forms.imageBackground.imageSource" data-upload-name-target="forms.imageBackground.imageSourceName" /></div>
        <details class="details-card">
          <summary>Advanced payload override</summary>
          <div class="details-body form-grid">
            <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.imageBackground.rawJson">${escapeHtml(form.rawJson)}</textarea></div>
          </div>
        </details>
        <div class="button-row">${appState.runtime.imagePending ? '<span class="pill warn">Request in progress...</span>' : ''}${appState.runtime.imagePending ? '<button class="btn danger" data-action="stop-image">Stop</button>' : ''}<button class="btn primary" data-action="run-image-background">Remove background</button></div>
      </div>
    </div>
  `;
}

function renderImageHistory() {
  return `
    <div class="panel">
      <h3>Recent image runs</h3>
      <div class="list">
        ${appState.state.history.imageRuns.length ? appState.state.history.imageRuns.map((run) => `
          <div class="history-item">
            <h4>${escapeHtml(run.kind)} · ${escapeHtml(run.model)}</h4>
            <div class="pill-row">
              <span class="pill">${escapeHtml(formatDateTime(run.createdAt))}</span>
              <span class="pill">${escapeHtml(truncate(run.prompt, 80))}</span>
              <span class="pill">Images: ${run.images?.length || 0}</span>
            </div>
            ${renderImageRunSummary(run)}
            <div class="media-grid">
              ${(run.images || []).map((url, index) => `
                <div class="media-card">
                  <img src="${url}" alt="Generated image ${index + 1}" />
                  <div class="body">
                    <button class="btn" data-action="download-image" data-id="${run.id}:${index}">Download</button>
                  </div>
                </div>`).join('')}
            </div>
            <details class="details-card"><summary>Raw response</summary><div class="details-body"><pre class="output-box">${escapeHtml(JSON.stringify(run.response, null, 2))}</pre></div></details>
            <div class="button-row"><button class="btn danger" data-action="remove-image-history" data-id="${run.id}">Remove</button></div>
          </div>
        `).join('') : '<div class="empty-state">No image runs yet.</div>'}
      </div>
    </div>
  `;
}

function renderImageView() {
  const active = appState.state.ui.activeImageTool;
  let toolMarkup = renderImageGenerate();
  if (active === 'edit') toolMarkup = renderImageEdit();
  if (active === 'multi') toolMarkup = renderImageMulti();
  if (active === 'upscale') toolMarkup = renderImageUpscale();
  if (active === 'background') toolMarkup = renderImageBackground();

  return `
    <div class="grid">
      <div class="tabs">
        ${Object.entries(IMAGE_TOOL_META).map(([key, meta]) => `<button class="tab ${active === key ? 'active' : ''}" data-action="image-tab" data-id="${key}">${meta.label}</button>`).join('')}
      </div>
      ${toolMarkup}
      ${renderImageHistory()}
    </div>
  `;
}

function renderChatView() {
  const form = appState.state.forms.chat;
  const sessions = appState.state.history.chatSessions;
  const selectedSession = getActiveChatSession() || sessions[0];
  const imageAttachments = form.imageAttachments || [];
  const imageAttachmentNames = form.imageAttachmentNames || [];
  return `
    <div class="chat-layout">
      <div class="panel chat-panel">
        <div class="chat-toolbar">
          <div class="field compact-field"><label>Model</label><select data-path="forms.chat.model">${optionList(getTextModels(), form.model)}</select></div>
          <div class="button-row">
            <button class="btn" data-action="new-chat">New chat</button>
            <label class="btn ghost file-btn">
              Attach images
              <input type="file" accept="image/*" multiple data-upload-chat-images="true" />
            </label>
            <button class="btn ghost" data-action="open-chat-image-url-modal">Add image URL</button>
          </div>
        </div>

        ${imageAttachments.length ? `
          <div class="attachment-strip">
            ${imageAttachments.map((url, index) => `
              <div class="attachment-chip">
                <img src="${url}" alt="Chat attachment ${index + 1}" />
                <span>${escapeHtml(imageAttachmentNames[index] || `Attachment ${index + 1}`)}</span>
                <button class="btn danger" data-action="remove-chat-attachment" data-id="${index}">Remove</button>
              </div>`).join('')}
            <button class="btn ghost" data-action="clear-chat-attachments">Clear all</button>
          </div>` : ''}

        <div class="chat-transcript">
          ${selectedSession?.turns?.length ? selectedSession.turns.map((turn) => `
            <div class="chat-bubble user">
              <div class="chat-meta">You · ${escapeHtml(formatDateTime(turn.createdAt))}</div>
              <div class="chat-copy">${escapeHtml(turn.userText || (turn.userImageUrls?.length || turn.userAttachments?.length ? '[Image prompt]' : ''))}</div>
            </div>
            <div class="chat-bubble assistant ${turn.streaming ? 'streaming' : ''}">
              <div class="chat-meta">${escapeHtml(selectedSession.model)}${turn.streaming ? ' · streaming…' : ''}</div>
              <div class="chat-copy markdown-body">${renderMarkdown(turn.assistantContent || (turn.streaming ? 'Waiting for first tokens…' : ''))}</div>
            </div>`).join('') : '<div class="empty-state">No responses yet. Send a prompt to start chatting.</div>'}
        </div>

        <div class="chat-composer">
              <div class="field">
                <label>Message</label>
            <textarea data-path="forms.chat.message" data-paste-chat-images="true" placeholder="Ask Venice anything, or paste / attach images for multimodal chat.">${escapeHtml(form.message)}</textarea>
              </div>
          <details class="details-card">
            <summary>Advanced chat settings</summary>
            <div class="details-body form-grid">
              <div class="field"><label>System prompt</label><textarea data-path="forms.chat.systemPrompt">${escapeHtml(form.systemPrompt)}</textarea></div>
              <div class="form-grid columns-2">
                <div class="field"><label>Reasoning effort</label><select data-path="forms.chat.reasoningEffort"><option value="">Default</option>${['none','minimal','low','medium','high','xhigh','max'].map((value) => `<option value="${value}" ${form.reasoningEffort === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>
                <div class="field"><label>Max completion tokens</label><input data-path="forms.chat.maxCompletionTokens" value="${escapeHtml(form.maxCompletionTokens)}" /></div>
              </div>
              <div class="form-grid columns-3">
                <div class="field"><label>Temperature</label><input data-path="forms.chat.temperature" value="${escapeHtml(form.temperature)}" /></div>
                <div class="field"><label>Top P</label><input data-path="forms.chat.topP" value="${escapeHtml(form.topP)}" /></div>
                <div class="field"><label>Seed</label><input data-path="forms.chat.seed" value="${escapeHtml(form.seed)}" /></div>
              </div>
              <div class="grid cols-2">
                <label class="check-row"><input type="checkbox" data-path="forms.chat.includeVeniceSystemPrompt" ${form.includeVeniceSystemPrompt ? 'checked' : ''} /> Include Venice system prompt</label>
                <label class="check-row"><input type="checkbox" data-path="forms.chat.stripThinking" ${form.stripThinking ? 'checked' : ''} /> Strip thinking response</label>
                <label class="check-row"><input type="checkbox" data-path="forms.chat.enableWebSearch" ${form.enableWebSearch ? 'checked' : ''} /> Enable web search</label>
                <label class="check-row"><input type="checkbox" data-path="forms.chat.enableWebScraping" ${form.enableWebScraping ? 'checked' : ''} /> Enable web scraping</label>
                <label class="check-row"><input type="checkbox" data-path="forms.chat.enableWebCitations" ${form.enableWebCitations ? 'checked' : ''} /> Enable web citations</label>
                <label class="check-row"><input type="checkbox" data-path="forms.chat.disableThinking" ${form.disableThinking ? 'checked' : ''} /> Disable thinking</label>
              </div>
              <div class="field"><label>Raw JSON merge</label><textarea data-path="forms.chat.rawJson">${escapeHtml(form.rawJson)}</textarea></div>
            </div>
          </details>
          <div class="button-row chat-actions">
            ${appState.runtime.chatStreaming ? '<span class="pill warn">Sending to Venice...</span>' : ''}
            ${appState.runtime.chatStreaming ? '<button class="btn danger" data-action="stop-chat">Stop</button>' : ''}
            <button class="btn primary" data-action="run-chat">Send</button>
          </div>
        </div>
      </div>

      <div class="panel">
        <h3>History</h3>
        <div class="list">
          ${sessions.length ? sessions.map((session) => `
            <div class="history-item ${selectedSession?.id === session.id ? 'active-history-item' : ''}">
              <h4>${escapeHtml(session.model)}</h4>
              <div class="pill-row">
                <span class="pill">${escapeHtml(formatDateTime(session.updatedAt || session.createdAt))}</span>
                <span class="pill">Turns: ${escapeHtml(String(session.turns?.length || 0))}</span>
              </div>
              <p class="small muted">${escapeHtml(truncate(session.turns?.at(-1)?.userText || '', 100))}</p>
              <div class="button-row">
                <button class="btn" data-action="open-chat" data-id="${session.id}">Open</button>
                <button class="btn danger" data-action="remove-chat-history" data-id="${session.id}">Remove</button>
              </div>
            </div>`).join('') : '<div class="empty-state">No chat sessions yet.</div>'}
        </div>
        ${selectedSession?.turns?.length ? `<details class="details-card" style="margin-top:16px;"><summary>Raw selected turn</summary><div class="details-body"><pre class="output-box">${escapeHtml(JSON.stringify(selectedSession.turns.at(-1)?.response || {}, null, 2))}</pre></div></details>` : ''}
      </div>
    </div>
  `;
}

function modelPrivacyPill(privacy) {
  if (privacy === 'private') return '<span class="pill warn">private</span>';
  if (privacy === 'anonymized') return '<span class="pill good">anonymized</span>';
  return `<span class="pill">${escapeHtml(privacy || 'n/a')}</span>`;
}

function renderModelsView() {
  const filter = appState.state.ui.activeModelsType;
  const search = (appState.state.ui.modelsSearch || '').toLowerCase();
  const filtered = getModelsByType(filter).filter((model) => {
    const haystack = JSON.stringify({ id: model.id, type: model.type, name: model.model_spec?.name, privacy: model.model_spec?.privacy, traits: model.model_spec?.traits, model_sets: model.model_spec?.model_sets }).toLowerCase();
    return !search || haystack.includes(search);
  });

  return `
    <div class="grid">
      <div class="panel">
        <div class="form-grid columns-2">
          <div class="field"><label>Type filter</label><select data-path="ui.activeModelsType"><option value="all">all</option>${['video','image','inpaint','upscale','text','music','tts','asr'].map((type) => `<option value="${type}" ${filter === type ? 'selected' : ''}>${type}</option>`).join('')}</select></div>
          <div class="field"><label>Search</label><input class="search-input" data-path="ui.modelsSearch" value="${escapeHtml(appState.state.ui.modelsSearch)}" placeholder="model id, name, privacy, trait" /></div>
        </div>
      </div>
      <div class="list">
        ${filtered.map((model) => `
          <div class="model-item">
            <h4>${escapeHtml(model.model_spec?.name || model.id)} <span class="muted tiny">(${escapeHtml(model.id)})</span></h4>
            <div class="pill-row">
              <span class="pill">${escapeHtml(model.type)}</span>
              ${modelPrivacyPill(model.model_spec?.privacy)}
              ${(model.model_spec?.traits || []).map((trait) => `<span class="pill">${escapeHtml(trait)}</span>`).join('')}
              ${(model.model_spec?.model_sets || []).slice(0, 4).map((set) => `<span class="pill">${escapeHtml(set)}</span>`).join('')}
            </div>
            <pre class="output-box">${escapeHtml(JSON.stringify({ constraints: model.model_spec?.constraints || null, capabilities: model.model_spec?.capabilities || null, context: model.model_spec?.availableContextTokens || null, maxCompletion: model.model_spec?.maxCompletionTokens || null }, null, 2))}</pre>
          </div>
        `).join('') || '<div class="empty-state">No models match the current filter.</div>'}
      </div>
    </div>
  `;
}

function renderDocsView() {
  return `
    <div class="grid">
      <div class="panel">
        <h3>${docOverview.title}</h3>
        <div class="list">
          ${docOverview.items.map((item) => `<div class="doc-item">${escapeHtml(item)}</div>`).join('')}
        </div>
      </div>
      <div class="grid cols-2">
        <div class="panel">
          <h3>Endpoint groups</h3>
          <div class="list">
            ${endpointGroups.map((group) => `
              <div class="doc-item">
                <h4>${escapeHtml(group.title)}</h4>
                <table>
                  <tbody>
                    ${group.endpoints.map(([endpoint, description]) => `<tr><td><code>${escapeHtml(endpoint)}</code></td><td>${escapeHtml(description)}</td></tr>`).join('')}
                  </tbody>
                </table>
              </div>`).join('')}
          </div>
        </div>
        <div class="panel">
          <h3>Error codes</h3>
          <table>
            <tbody>
              ${errorCodes.map(([code, description]) => `<tr><td><strong>${escapeHtml(code)}</strong></td><td>${escapeHtml(description)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="grid cols-2">
        <div class="panel">
          <h3>Response headers</h3>
          <table><tbody>${responseHeaders.map(([name, desc]) => `<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(desc)}</td></tr>`).join('')}</tbody></table>
        </div>
        <div class="panel">
          <h3>Rate limits</h3>
          ${rateLimitTables.map((table) => `
            <div class="doc-item">
              <h4>${escapeHtml(table.title)}</h4>
              <div class="table-wrap"><table><thead><tr>${table.columns.map((col) => `<th>${escapeHtml(col)}</th>`).join('')}</tr></thead><tbody>${table.rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
            </div>`).join('')}
        </div>
      </div>
      <div class="panel">
        <h3>Implementation notes</h3>
        <div class="list">
          ${implementationNotes.map((note) => `<div class="doc-item">${escapeHtml(note)}</div>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function renderSettingsView() {
  return `
    <div class="grid cols-2">
      <div class="panel">
        <h3>Persistence</h3>
        <div class="list">
          <label class="check-row"><input type="checkbox" data-path="settings.persistKeyInLocalStorage" ${appState.state.settings.persistKeyInLocalStorage ? 'checked' : ''} /> Persist API key in localStorage</label>
          <label class="check-row"><input type="checkbox" data-path="settings.saveHistory" ${appState.state.settings.saveHistory ? 'checked' : ''} /> Save local history</label>
          <label class="check-row"><input type="checkbox" data-path="settings.autoPollVideoJobs" ${appState.state.settings.autoPollVideoJobs ? 'checked' : ''} /> Auto-poll video jobs</label>
          <label class="check-row"><input type="checkbox" data-path="settings.stripThinkingByDefault" ${appState.state.settings.stripThinkingByDefault ? 'checked' : ''} /> Prefer stripped thinking by default</label>
        </div>
      </div>
      <div class="panel">
        <h3>Local tools</h3>
        <div class="button-row">
          <button class="btn" data-action="download-json">Export local state</button>
          <button class="btn danger" data-action="reset-state">Reset local state</button>
          <button class="btn" data-action="refresh-catalog">Reload live catalog</button>
        </div>
        <pre class="output-box">${escapeHtml(JSON.stringify({ catalogLoadedAt: appState.catalog.lastLoadedAt, modelCount: appState.catalog.models.length, videoHistory: appState.state.history.videoJobs.length, imageHistory: appState.state.history.imageRuns.length, chatHistory: appState.state.history.chatSessions.length }, null, 2))}</pre>
      </div>
    </div>
  `;
}

function renderInspector() {
  if (!appState.state.ui.inspectorOpen) return '';
  const current = appState.runtime.currentResponse;
  return `
    <div class="inspector-shell">
      <button class="inspector-backdrop" data-action="close-inspector" aria-label="Close inspector"></button>
      <aside class="inspector">
        <div class="inspector-header">
          <h3 class="section-title">Inspector</h3>
          <button class="btn ghost" data-action="close-inspector">Close</button>
        </div>
        <div class="panel">
          <h4>Current response</h4>
          ${current ? `<pre class="output-box">${escapeHtml(JSON.stringify(current, null, 2))}</pre>` : '<div class="empty-state">Run an action to inspect the latest response payload.</div>'}
        </div>
        <div class="panel">
          <h4>Trait aliases</h4>
          <pre class="output-box">${escapeHtml(JSON.stringify(appState.catalog.traits, null, 2))}</pre>
        </div>
        <div class="panel">
          <h4>Compatibility aliases</h4>
          <pre class="output-box">${escapeHtml(JSON.stringify(appState.catalog.compatibility, null, 2))}</pre>
        </div>
      </aside>
    </div>
  `;
}

function renderChatImageUrlModal() {
  if (!appState.state.ui.chatImageUrlModalOpen) return '';
  return `
    <div class="modal-shell">
      <button class="modal-backdrop" data-action="close-chat-image-url-modal" aria-label="Close image URL modal"></button>
      <div class="modal-card panel">
        <h3>Add image URL</h3>
        <div class="field">
          <label>Image URL or data URL</label>
          <textarea data-path="ui.chatImageUrlDraft" placeholder="https://... or data:image/...">${escapeHtml(appState.state.ui.chatImageUrlDraft)}</textarea>
        </div>
        <div class="button-row">
          <button class="btn primary" data-action="add-chat-image-url">Add</button>
          <button class="btn ghost" data-action="close-chat-image-url-modal">Cancel</button>
        </div>
      </div>
    </div>
  `;
}

function renderMainView() {
  const view = appState.state.ui.activeView;
  if (view === 'video') return renderVideoView();
  if (view === 'image') return renderImageView();
  if (view === 'chat') return renderChatView();
  if (view === 'models') return renderModelsView();
  if (view === 'docs') return renderDocsView();
  return renderSettingsView();
}

function render() {
  const root = appRoot();
  root.innerHTML = `
    <div class="app-shell">
      ${renderSidebar()}
      <main class="main">
        ${renderHero()}
        ${renderStatus()}
        ${renderMainView()}
      </main>
    </div>
    ${renderInspector()}
    ${renderChatImageUrlModal()}
  `;
  bindInputHandlers();
}

async function init() {
  render();
  restoreBinaryImageObjectUrls();
  await restoreImageHistoryPreviews();
  if (appState.state.apiKey) {
    await refreshCatalog();
  }
  await restoreCompletedVideoPreviews();
}

if (typeof document !== 'undefined') {
  init();
}
