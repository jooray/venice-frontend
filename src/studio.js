import { formatApiError, imageItemToDataUrl } from './api.js';
import {
  createId,
  upsertHistoryItem,
  removeHistoryItem,
  fileToDataUrl,
  downloadText,
  formatDateTime,
  truncate,
} from './state.js';
import { escapeHtml } from './markdown.js';
import { putImage, getImages, deleteImages } from './blobstore.js';
import {
  catalog,
  modelsByType,
  modelById,
  imageModels,
  inpaintModels,
  videoModels,
  videoModelsFor,
  firstAvailableModel,
  hasModel,
  pickAllowedValue,
} from './catalog.js';
import { docOverview, endpointGroups, errorCodes, responseHeaders, rateLimitTables, implementationNotes } from './docs-data.js';

const IMAGE_TOOLS = {
  generate: 'Generate',
  edit: 'Edit',
  multi: 'Multi-edit',
  upscale: 'Upscale',
  background: 'Remove background',
};

// Generated image bytes, keyed by the ids stored on each run.
const imageCache = new Map();

const MODEL_TYPES = ['all', 'text', 'image', 'inpaint', 'video', 'upscale', 'music', 'tts', 'asr', 'embedding'];

export function createStudio(ctx) {
  const { state, api, save, setStatus, refreshCatalog } = ctx;

  let root = null;
  const runtime = {
    // runId -> AbortController, so several image runs can be in flight at once.
    imageAborts: new Map(),
    pollTimers: {},
    elapsedTimer: null,
  };

  function setByPath(path, value) {
    const parts = path.split('.');
    let cursor = state;
    for (let index = 0; index < parts.length - 1; index += 1) cursor = cursor[parts[index]];
    cursor[parts.at(-1)] = value;
  }

  function jsonOrNull(text) {
    if (!text?.trim()) return null;
    return JSON.parse(text);
  }

  function splitLines(text) {
    return (text || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  /* --------------------------------------------------------- model syncing */

  function syncVideoForModel() {
    const form = state.forms.video;
    const constraints = modelById(form.model)?.model_spec?.constraints || {};
    if (constraints.model_type) form.generationType = constraints.model_type;
    form.duration = pickAllowedValue(form.duration, constraints.durations || [], form.duration || '5s');
    form.resolution = constraints.resolutions?.length
      ? pickAllowedValue(form.resolution, constraints.resolutions, constraints.resolutions[0])
      : '';
    form.aspectRatio = constraints.aspect_ratios?.length
      ? pickAllowedValue(form.aspectRatio, constraints.aspect_ratios, constraints.aspect_ratios[0])
      : '';
    if (!constraints.audio) form.audio = false;
    else if (!constraints.audio_configurable) form.audio = true;
  }

  function syncVideoForType() {
    const form = state.forms.video;
    const models = videoModelsFor(form.generationType);
    if (!hasModel(models, form.model)) form.model = firstAvailableModel(models);
    syncVideoForModel();
  }

  function syncImageGenerateForModel() {
    const form = state.forms.imageGenerate;
    const constraints = modelById(form.model)?.model_spec?.constraints || {};
    const ratios = constraints.aspectRatios || [];
    const resolutions = constraints.resolutions || [];
    form.aspectRatio = ratios.length
      ? pickAllowedValue(form.aspectRatio, ratios, constraints.defaultAspectRatio || ratios[0])
      : '';
    form.resolution = resolutions.length
      ? pickAllowedValue(form.resolution, resolutions, constraints.defaultResolution || resolutions[0])
      : '';
  }

  function applyCatalogDefaults() {
    if (!catalog.models.length) return;
    const form = state.forms;

    if (!['text-to-video', 'image-to-video'].includes(form.video.generationType)) {
      form.video.generationType = 'text-to-video';
    }
    if (!hasModel(videoModels(), form.video.model)) {
      form.video.model = firstAvailableModel(videoModelsFor(form.video.generationType), firstAvailableModel(videoModels()));
    }
    if (!hasModel(imageModels(), form.imageGenerate.model)) {
      form.imageGenerate.model = firstAvailableModel(imageModels());
    }
    if (!hasModel(inpaintModels(), form.imageEdit.modelId)) {
      form.imageEdit.modelId = firstAvailableModel(inpaintModels());
    }
    if (!hasModel(inpaintModels(), form.imageMultiEdit.modelId)) {
      form.imageMultiEdit.modelId = firstAvailableModel(inpaintModels());
    }

    syncVideoForType();
    syncImageGenerateForModel();
    save();
  }

  /* ------------------------------------------------------------- video ops */

  function videoConstraints() {
    return modelById(state.forms.video.model)?.model_spec?.constraints || {};
  }

  function buildVideoQuotePayload() {
    const form = state.forms.video;
    const constraints = videoConstraints();
    const payload = { model: form.model, duration: form.duration };
    if (form.resolution && constraints.resolutions?.length) payload.resolution = form.resolution;
    if (form.aspectRatio && constraints.aspect_ratios?.length) payload.aspect_ratio = form.aspectRatio;
    if (constraints.audio_configurable) payload.audio = Boolean(form.audio);
    if (form.upscaleFactor) payload.upscale_factor = Number(form.upscaleFactor);
    return payload;
  }

  function buildVideoPayload() {
    const form = state.forms.video;
    const constraints = videoConstraints();
    const isImageToVideo = constraints.model_type === 'image-to-video';
    const payload = {
      model: form.model,
      prompt: form.prompt.trim(),
      negative_prompt: form.negativePrompt.trim(),
      duration: form.duration,
    };
    if (form.resolution) payload.resolution = form.resolution;
    if (form.aspectRatio && constraints.aspect_ratios?.length) payload.aspect_ratio = form.aspectRatio;
    if (form.upscaleFactor) payload.upscale_factor = Number(form.upscaleFactor);
    if (constraints.audio_configurable) payload.audio = Boolean(form.audio);
    if (isImageToVideo && form.imageSource) payload.image_url = form.imageSource;
    if (isImageToVideo && form.endImageSource) payload.end_image_url = form.endImageSource;
    if (constraints.audio_input && form.audioSource) payload.audio_url = form.audioSource;
    if (constraints.video_input && form.videoSource) payload.video_url = form.videoSource;
    if (isImageToVideo && form.referenceImagesText.trim()) payload.reference_image_urls = splitLines(form.referenceImagesText);
    if (isImageToVideo && form.sceneImagesText.trim()) payload.scene_image_urls = splitLines(form.sceneImagesText);
    if (isImageToVideo && form.elementsJson.trim()) payload.elements = jsonOrNull(form.elementsJson);
    if (form.rawJson.trim()) Object.assign(payload, jsonOrNull(form.rawJson));
    return payload;
  }

  function validateVideo(forQuote) {
    const form = state.forms.video;
    const constraints = videoConstraints();
    if (!form.model) return 'Choose a video model first.';
    if (forQuote) return '';
    if (!form.prompt.trim()) return 'Enter a video prompt first.';
    if (constraints.model_type === 'image-to-video' && !form.imageSource.trim()) {
      return 'This model needs a reference image.';
    }
    if (constraints.video_input && !constraints.image_input && !form.videoSource.trim()) {
      return 'This model needs a reference video.';
    }
    return '';
  }

  async function quoteVideo() {
    const error = validateVideo(true);
    if (error) return setStatus('warning', error);
    try {
      const result = await api.quoteVideo(buildVideoQuotePayload());
      setStatus('success', `Quote: ${result.data.quote} USD`);
    } catch (caught) {
      setStatus('error', formatApiError(caught));
    }
  }

  async function queueVideo() {
    const error = validateVideo(false);
    if (error) return setStatus('warning', error);
    try {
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
      state.history.videoJobs = upsertHistoryItem(state.history.videoJobs, item, 50);
      save();
      setStatus('success', `Queued ${result.data.queue_id}`);
      renderVideoJobs();
      if (state.settings.autoPollVideoJobs) pollVideo(item.id, true);
    } catch (caught) {
      setStatus('error', formatApiError(caught));
    }
  }

  function schedulePoll(jobId) {
    clearPoll(jobId);
    runtime.pollTimers[jobId] = window.setTimeout(() => pollVideo(jobId, true), 6000);
  }

  function clearPoll(jobId) {
    const timer = runtime.pollTimers[jobId];
    if (!timer) return;
    window.clearTimeout(timer);
    delete runtime.pollTimers[jobId];
  }

  async function pollVideo(jobId, silent = false) {
    const item = state.history.videoJobs.find((entry) => entry.id === jobId);
    if (!item) return;
    try {
      const result = await api.retrieveVideo({ model: item.model, queue_id: item.queueId });
      if ((result.contentType || '').includes('application/json')) {
        item.status = result.data.status || 'PROCESSING';
        item.lastResponse = result.data;
        item.updatedAt = new Date().toISOString();
        item.lastError = '';
        if (!silent) setStatus('warning', `${item.queueId} is still processing.`);
        if (state.settings.autoPollVideoJobs) schedulePoll(jobId);
      } else {
        clearPoll(jobId);
        if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
        const objectUrl = URL.createObjectURL(result.data);
        item.objectUrl = objectUrl;
        item.downloadUrl = objectUrl;
        item.status = 'COMPLETED';
        item.updatedAt = new Date().toISOString();
        item.lastError = '';
        item.lastResponse = { contentType: result.contentType, size: result.data.size };
        setStatus('success', `${item.queueId} is ready.`);
      }
      save();
      renderVideoJobs();
    } catch (caught) {
      clearPoll(jobId);
      item.lastError = formatApiError(caught);
      item.status = 'ERROR';
      item.updatedAt = new Date().toISOString();
      save();
      setStatus('error', `${item.queueId}: ${item.lastError}`);
      renderVideoJobs();
    }
  }

  async function cleanupVideo(jobId) {
    const item = state.history.videoJobs.find((entry) => entry.id === jobId);
    if (!item) return;
    try {
      const result = await api.completeVideo({ model: item.model, queue_id: item.queueId });
      clearPoll(jobId);
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      item.objectUrl = '';
      item.downloadUrl = '';
      item.completedAt = new Date().toISOString();
      item.status = result.data.success ? 'CLEANED_UP' : item.status;
      save();
      setStatus('success', `Cleanup ${result.data.success ? 'succeeded' : 'did not complete'}.`);
      renderVideoJobs();
    } catch (caught) {
      setStatus('error', formatApiError(caught));
    }
  }

  /* ------------------------------------------------------------- image ops */

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function imageMime(format) {
    if (format === 'jpg' || format === 'jpeg') return 'image/jpeg';
    if (format === 'webp') return 'image/webp';
    return 'image/png';
  }

  /**
   * Starts a run and returns immediately. Runs are tracked as entries in the
   * history list so several can be in flight at once and the form stays free
   * for the next request. Only the runs list re-renders on completion — a full
   * re-render would wipe out whatever the user is typing.
   */
  function startImageRun({ kind, model, prompt, format, call, parse }) {
    const run = {
      id: createId('image'),
      kind,
      model,
      prompt,
      format: format || 'png',
      createdAt: new Date().toISOString(),
      status: 'running',
      // Only ids are persisted; the bytes live in IndexedDB.
      imageRefs: [],
      error: '',
    };
    state.history.imageRuns = upsertHistoryItem(state.history.imageRuns, run, 50);

    const controller = new AbortController();
    runtime.imageAborts.set(run.id, controller);
    save();
    renderImageRuns();

    (async () => {
      try {
        const result = await call(controller.signal);
        const dataUrls = await parse(result);
        const refs = [];
        for (const dataUrl of dataUrls) {
          const id = createId('img');
          imageCache.set(id, dataUrl);
          await putImage(id, dataUrl);
          refs.push(id);
        }
        run.imageRefs = refs;
        run.status = 'done';
        setStatus('success', `${kind === 'generate' ? 'Generated' : 'Finished'} ${refs.length} image(s).`);
      } catch (error) {
        if (error?.name === 'AbortError') {
          run.status = 'stopped';
        } else {
          run.status = 'error';
          run.error = formatApiError(error);
          setStatus('error', run.error);
        }
      } finally {
        runtime.imageAborts.delete(run.id);
        save();
        renderImageRuns();
      }
    })();
  }

  function runImageGenerate() {
    const form = state.forms.imageGenerate;
    if (!form.model) return setStatus('warning', 'Choose an image model first.');
    if (!form.prompt.trim()) return setStatus('warning', 'Enter a prompt first.');

    const payload = {
      model: form.model,
      prompt: form.prompt.trim(),
      format: form.format,
      safe_mode: Boolean(form.safeMode),
      hide_watermark: Boolean(form.hideWatermark),
      embed_exif_metadata: Boolean(form.embedExifMetadata),
    };
    if (form.negativePrompt.trim()) payload.negative_prompt = form.negativePrompt.trim();
    if (form.stylePreset) payload.style_preset = form.stylePreset;
    if (form.variants) payload.variants = Number(form.variants);
    if (form.quality) payload.quality = form.quality;
    if (form.enhancePrompt) payload.enhance_prompt = true;
    if (form.enableWebSearch) payload.enable_web_search = true;
    if (form.cfgScale) payload.cfg_scale = Number(form.cfgScale);
    if (form.steps) payload.steps = Number(form.steps);
    if (form.seed) payload.seed = Number(form.seed);
    if (form.width) payload.width = Number(form.width);
    if (form.height) payload.height = Number(form.height);
    if (form.aspectRatio) payload.aspect_ratio = form.aspectRatio;
    if (form.resolution) payload.resolution = form.resolution;
    try {
      if (form.rawJson.trim()) Object.assign(payload, jsonOrNull(form.rawJson));
    } catch {
      return setStatus('error', 'Raw JSON merge is not valid JSON.');
    }

    return startImageRun({
      kind: 'generate',
      model: payload.model,
      prompt: payload.prompt,
      format: payload.format,
      call: (signal) => api.generateImage(payload, { signal }),
      parse: async (result) => {
        const mime = imageMime(payload.format);
        const items = result.data.data || result.data.images || [];
        return items.map((item) => imageItemToDataUrl(item, mime)).filter(Boolean);
      },
    });
  }

  function runBinaryImageOp(kind, buildPayload, callApi) {
    let payload;
    try {
      payload = buildPayload();
    } catch {
      return setStatus('error', 'Raw JSON merge is not valid JSON.');
    }
    return startImageRun({
      kind,
      model: payload.modelId || kind,
      prompt: payload.prompt || payload.enhancePrompt || '',
      format: 'png',
      call: (signal) => callApi(payload, { signal }),
      parse: async (result) => [await blobToDataUrl(result.data)],
    });
  }

  function runImageEdit() {
    const form = state.forms.imageEdit;
    if (!form.modelId) return setStatus('warning', 'Choose an edit model first.');
    if (!form.prompt.trim()) return setStatus('warning', 'Enter an edit prompt first.');
    if (!form.imageSource.trim()) return setStatus('warning', 'Add a source image first.');
    return runBinaryImageOp(
      'edit',
      () => {
        const payload = { modelId: form.modelId, prompt: form.prompt.trim(), image: form.imageSource };
        if (form.aspectRatio && form.aspectRatio !== 'auto') payload.aspect_ratio = form.aspectRatio;
        if (form.rawJson.trim()) Object.assign(payload, jsonOrNull(form.rawJson));
        return payload;
      },
      (payload, options) => api.editImage(payload, options)
    );
  }

  function runImageMultiEdit() {
    const form = state.forms.imageMultiEdit;
    const images = [form.imageOne, form.imageTwo, form.imageThree].filter(Boolean);
    if (!form.modelId) return setStatus('warning', 'Choose a model first.');
    if (!form.prompt.trim()) return setStatus('warning', 'Enter a prompt first.');
    if (!images.length) return setStatus('warning', 'Add at least one source image.');
    return runBinaryImageOp(
      'multi-edit',
      () => {
        const payload = { modelId: form.modelId, prompt: form.prompt.trim(), images };
        if (form.rawJson.trim()) Object.assign(payload, jsonOrNull(form.rawJson));
        return payload;
      },
      (payload, options) => api.multiEditImage(payload, options)
    );
  }

  function runImageUpscale() {
    const form = state.forms.imageUpscale;
    if (!form.imageSource.trim()) return setStatus('warning', 'Add a source image first.');
    return runBinaryImageOp(
      'upscale',
      () => {
        const payload = {
          image: form.imageSource,
          scale: Number(form.scale),
          enhance: Boolean(form.enhance),
          enhanceCreativity: Number(form.enhanceCreativity),
          replication: Number(form.replication),
        };
        if (form.enhancePrompt.trim()) payload.enhancePrompt = form.enhancePrompt.trim();
        if (form.rawJson.trim()) Object.assign(payload, jsonOrNull(form.rawJson));
        return payload;
      },
      (payload, options) => api.upscaleImage(payload, options)
    );
  }

  function runBackgroundRemove() {
    const form = state.forms.imageBackground;
    if (!form.imageSource.trim()) return setStatus('warning', 'Add a source image first.');
    return runBinaryImageOp(
      'background-remove',
      () => {
        const payload = { image: form.imageSource };
        if (form.rawJson.trim()) Object.assign(payload, jsonOrNull(form.rawJson));
        return payload;
      },
      (payload, options) => api.backgroundRemove(payload, options)
    );
  }

  /* -------------------------------------------------------------- markup */

  function pageHeader(title, description, actions = '') {
    return `
      <header class="page-head">
        <div>
          <h1>${escapeHtml(title)}</h1>
          <p>${escapeHtml(description)}</p>
        </div>
        ${actions ? `<div class="page-actions">${actions}</div>` : ''}
      </header>`;
  }

  function optionList(items, selected) {
    const counts = items.reduce((acc, item) => {
      const label = item.model_spec?.name || item.id;
      acc[label] = (acc[label] || 0) + 1;
      return acc;
    }, {});
    return items
      .map((item) => {
        const base = item.model_spec?.name || item.id;
        const label = counts[base] > 1 ? `${base} (${item.model_spec?.constraints?.model_type || item.id})` : base;
        return `<option value="${escapeHtml(item.id)}" ${item.id === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
      })
      .join('');
  }

  function sourceField(config) {
    const { label, value, path, nameTarget, accept, placeholder } = config;
    return `
      <div class="field source-field" data-paste-target="${path}" ${nameTarget ? `data-paste-name="${nameTarget}"` : ''}>
        <span>${escapeHtml(label)}</span>
        <textarea data-path="${path}" rows="2" placeholder="${escapeHtml(placeholder || 'Paste a URL or data URL, or upload below.')}">${escapeHtml(value || '')}</textarea>
        <div class="row">
          <label class="file-btn">Upload<input type="file" accept="${accept}" data-upload="${path}" ${nameTarget ? `data-upload-name="${nameTarget}"` : ''} /></label>
          ${value ? '<span class="chip good">Attached</span>' : '<span class="chip">Empty</span>'}
        </div>
      </div>`;
  }

  function renderVideo() {
    const form = state.forms.video;
    const models = videoModelsFor(form.generationType);
    const constraints = videoConstraints();
    const durations = constraints.durations || [];
    const resolutions = constraints.resolutions || [];
    const ratios = constraints.aspect_ratios || [];
    const needsImage = form.generationType === 'image-to-video';
    const audioToggle = Boolean(constraints.audio && constraints.audio_configurable);

    return `
      ${pageHeader('Video', 'Quote, queue, poll and download Venice video jobs.')}
      <div class="stack">
        <section class="card">
          <div class="grid-3">
            <label class="field"><span>Type</span>
              <select data-path="forms.video.generationType">
                <option value="text-to-video" ${form.generationType === 'text-to-video' ? 'selected' : ''}>Text to video</option>
                <option value="image-to-video" ${form.generationType === 'image-to-video' ? 'selected' : ''}>Image to video</option>
              </select>
            </label>
            <label class="field"><span>Model</span><select data-path="forms.video.model">${optionList(models, form.model)}</select></label>
            <label class="field"><span>Duration</span>
              <select data-path="forms.video.duration">${durations.map((value) => `<option value="${value}" ${form.duration === value ? 'selected' : ''}>${value}</option>`).join('')}</select>
            </label>
          </div>
          <div class="grid-3">
            ${resolutions.length ? `<label class="field"><span>Resolution</span><select data-path="forms.video.resolution">${resolutions.map((value) => `<option value="${value}" ${form.resolution === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>` : ''}
            ${ratios.length ? `<label class="field"><span>Aspect ratio</span><select data-path="forms.video.aspectRatio">${ratios.map((value) => `<option value="${value}" ${form.aspectRatio === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>` : ''}
            ${audioToggle ? `<label class="toggle-row"><input type="checkbox" data-path="forms.video.audio" ${form.audio ? 'checked' : ''} /><span class="toggle-copy"><strong>Generate audio</strong></span></label>` : ''}
          </div>
          <label class="field"><span>Prompt</span><textarea data-path="forms.video.prompt" rows="3" placeholder="Describe the video">${escapeHtml(form.prompt)}</textarea></label>
          <label class="field"><span>Negative prompt</span><textarea data-path="forms.video.negativePrompt" rows="2">${escapeHtml(form.negativePrompt)}</textarea></label>
          ${needsImage ? sourceField({ label: 'Reference image (required)', value: form.imageSource, path: 'forms.video.imageSource', nameTarget: 'forms.video.imageSourceName', accept: 'image/*' }) : ''}
          ${constraints.audio_input ? sourceField({ label: 'Reference audio', value: form.audioSource, path: 'forms.video.audioSource', nameTarget: 'forms.video.audioSourceName', accept: 'audio/*' }) : ''}
          ${constraints.video_input ? sourceField({ label: 'Reference video', value: form.videoSource, path: 'forms.video.videoSource', nameTarget: 'forms.video.videoSourceName', accept: 'video/*' }) : ''}
          <details class="raw-json">
            <summary>Advanced</summary>
            <div class="stack">
              ${needsImage ? `
                <label class="field"><span>End image</span><textarea data-path="forms.video.endImageSource" rows="2">${escapeHtml(form.endImageSource)}</textarea></label>
                <label class="field"><span>Reference images (one per line)</span><textarea data-path="forms.video.referenceImagesText" rows="2">${escapeHtml(form.referenceImagesText)}</textarea></label>
                <label class="field"><span>Scene images (one per line)</span><textarea data-path="forms.video.sceneImagesText" rows="2">${escapeHtml(form.sceneImagesText)}</textarea></label>
                <label class="field"><span>Elements JSON</span><textarea data-path="forms.video.elementsJson" rows="2">${escapeHtml(form.elementsJson)}</textarea></label>` : ''}
              <label class="field"><span>Upscale factor</span><input data-path="forms.video.upscaleFactor" value="${escapeHtml(form.upscaleFactor)}" placeholder="1, 2 or 4" /></label>
              <label class="field"><span>Raw JSON merge</span><textarea data-path="forms.video.rawJson" rows="2">${escapeHtml(form.rawJson)}</textarea></label>
            </div>
          </details>
          <div class="row">
            <button class="btn" data-action="quote-video">Get quote</button>
            <button class="btn primary" data-action="queue-video">Queue video</button>
          </div>
        </section>

        <section class="card">
          <h2>Video jobs</h2>
          <div data-jobs>${videoJobsMarkup()}</div>
        </section>
      </div>`;
  }

  function renderImageGenerateForm() {
    const form = state.forms.imageGenerate;
    const constraints = modelById(form.model)?.model_spec?.constraints || {};
    const ratios = constraints.aspectRatios || [];
    const resolutions = constraints.resolutions || [];
    return `
      <section class="card">
        <div class="grid-3">
          <label class="field"><span>Model</span><select data-path="forms.imageGenerate.model">${optionList(imageModels(), form.model)}</select></label>
          <label class="field"><span>Format</span><select data-path="forms.imageGenerate.format">${['webp', 'png', 'jpeg'].map((value) => `<option value="${value}" ${form.format === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
          <label class="field"><span>Variants</span><select data-path="forms.imageGenerate.variants">${[1, 2, 3, 4].map((value) => `<option value="${value}" ${form.variants === String(value) ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
        </div>
        <label class="field"><span>Prompt</span><textarea data-path="forms.imageGenerate.prompt" rows="3">${escapeHtml(form.prompt)}</textarea></label>
        <label class="field"><span>Negative prompt</span><textarea data-path="forms.imageGenerate.negativePrompt" rows="2">${escapeHtml(form.negativePrompt)}</textarea></label>
        <details class="raw-json">
          <summary>Look and layout</summary>
          <div class="stack">
            <div class="grid-3">
              <label class="field"><span>Style preset</span><select data-path="forms.imageGenerate.stylePreset"><option value="">None</option>${catalog.imageStyles.map((style) => `<option value="${escapeHtml(style)}" ${form.stylePreset === style ? 'selected' : ''}>${escapeHtml(style)}</option>`).join('')}</select></label>
              <label class="field"><span>Aspect ratio</span><select data-path="forms.imageGenerate.aspectRatio"><option value="">Default</option>${ratios.map((value) => `<option value="${value}" ${form.aspectRatio === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
              <label class="field"><span>Resolution</span><select data-path="forms.imageGenerate.resolution"><option value="">Default</option>${resolutions.map((value) => `<option value="${value}" ${form.resolution === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
            </div>
            <div class="grid-3">
              <label class="field"><span>Width</span><input data-path="forms.imageGenerate.width" value="${escapeHtml(form.width)}" /></label>
              <label class="field"><span>Height</span><input data-path="forms.imageGenerate.height" value="${escapeHtml(form.height)}" /></label>
              <label class="field"><span>Quality</span><select data-path="forms.imageGenerate.quality"><option value="">Default</option>${['low', 'medium', 'high'].map((value) => `<option value="${value}" ${form.quality === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
            </div>
          </div>
        </details>
        <details class="raw-json">
          <summary>Generation controls</summary>
          <div class="stack">
            <div class="grid-3">
              <label class="field"><span>CFG scale</span><input data-path="forms.imageGenerate.cfgScale" value="${escapeHtml(form.cfgScale)}" /></label>
              <label class="field"><span>Steps</span><input data-path="forms.imageGenerate.steps" value="${escapeHtml(form.steps)}" /></label>
              <label class="field"><span>Seed</span><input data-path="forms.imageGenerate.seed" value="${escapeHtml(form.seed)}" /></label>
            </div>
            <div class="toggle-list">
              ${['safeMode:Safe mode', 'hideWatermark:Hide watermark', 'embedExifMetadata:Embed EXIF metadata', 'enhancePrompt:Enhance prompt', 'enableWebSearch:Enable web search']
                .map((entry) => {
                  const [key, label] = entry.split(':');
                  return `<label class="toggle-row"><input type="checkbox" data-path="forms.imageGenerate.${key}" ${form[key] ? 'checked' : ''} /><span class="toggle-copy"><strong>${label}</strong></span></label>`;
                })
                .join('')}
            </div>
            <label class="field"><span>Raw JSON merge</span><textarea data-path="forms.imageGenerate.rawJson" rows="2">${escapeHtml(form.rawJson)}</textarea></label>
          </div>
        </details>
        <div class="row">
          <button class="btn primary" data-action="run-image-generate">Generate</button>
        </div>
      </section>`;
  }

  function renderImageEditForm() {
    const form = state.forms.imageEdit;
    return `
      <section class="card">
        <div class="grid-2">
          <label class="field"><span>Model</span><select data-path="forms.imageEdit.modelId">${optionList(inpaintModels(), form.modelId)}</select></label>
          <label class="field"><span>Aspect ratio</span><input data-path="forms.imageEdit.aspectRatio" value="${escapeHtml(form.aspectRatio)}" /></label>
        </div>
        <label class="field"><span>Prompt</span><textarea data-path="forms.imageEdit.prompt" rows="3">${escapeHtml(form.prompt)}</textarea></label>
        ${sourceField({ label: 'Source image', value: form.imageSource, path: 'forms.imageEdit.imageSource', nameTarget: 'forms.imageEdit.imageSourceName', accept: 'image/*' })}
        <div class="row">
          <button class="btn primary" data-action="run-image-edit">Run edit</button>
        </div>
      </section>`;
  }

  function renderImageMultiForm() {
    const form = state.forms.imageMultiEdit;
    return `
      <section class="card">
        <label class="field"><span>Model</span><select data-path="forms.imageMultiEdit.modelId">${optionList(inpaintModels(), form.modelId)}</select></label>
        <label class="field"><span>Prompt</span><textarea data-path="forms.imageMultiEdit.prompt" rows="3">${escapeHtml(form.prompt)}</textarea></label>
        <div class="grid-3">
          ${sourceField({ label: 'Image 1', value: form.imageOne, path: 'forms.imageMultiEdit.imageOne', nameTarget: 'forms.imageMultiEdit.imageOneName', accept: 'image/*' })}
          ${sourceField({ label: 'Image 2', value: form.imageTwo, path: 'forms.imageMultiEdit.imageTwo', nameTarget: 'forms.imageMultiEdit.imageTwoName', accept: 'image/*' })}
          ${sourceField({ label: 'Image 3', value: form.imageThree, path: 'forms.imageMultiEdit.imageThree', nameTarget: 'forms.imageMultiEdit.imageThreeName', accept: 'image/*' })}
        </div>
        <div class="row">
          <button class="btn primary" data-action="run-image-multi">Run multi-edit</button>
        </div>
      </section>`;
  }

  function renderImageUpscaleForm() {
    const form = state.forms.imageUpscale;
    return `
      <section class="card">
        ${sourceField({ label: 'Source image', value: form.imageSource, path: 'forms.imageUpscale.imageSource', nameTarget: 'forms.imageUpscale.imageSourceName', accept: 'image/*' })}
        <div class="grid-2">
          <label class="field"><span>Scale</span><input data-path="forms.imageUpscale.scale" value="${escapeHtml(form.scale)}" /></label>
          <label class="field"><span>Replication</span><input data-path="forms.imageUpscale.replication" value="${escapeHtml(form.replication)}" /></label>
        </div>
        <label class="toggle-row"><input type="checkbox" data-path="forms.imageUpscale.enhance" ${form.enhance ? 'checked' : ''} /><span class="toggle-copy"><strong>Enhance while upscaling</strong></span></label>
        <div class="grid-2">
          <label class="field"><span>Enhance creativity</span><input data-path="forms.imageUpscale.enhanceCreativity" value="${escapeHtml(form.enhanceCreativity)}" /></label>
          <label class="field"><span>Enhance prompt</span><input data-path="forms.imageUpscale.enhancePrompt" value="${escapeHtml(form.enhancePrompt)}" /></label>
        </div>
        <div class="row">
          <button class="btn primary" data-action="run-image-upscale">Upscale</button>
        </div>
      </section>`;
  }

  function renderImageBackgroundForm() {
    const form = state.forms.imageBackground;
    return `
      <section class="card">
        ${sourceField({ label: 'Source image', value: form.imageSource, path: 'forms.imageBackground.imageSource', nameTarget: 'forms.imageBackground.imageSourceName', accept: 'image/*' })}
        <div class="row">
          <button class="btn primary" data-action="run-image-background">Remove background</button>
        </div>
      </section>`;
  }

  function renderImage() {
    const active = state.ui.activeImageTool;
    const forms = {
      generate: renderImageGenerateForm,
      edit: renderImageEditForm,
      multi: renderImageMultiForm,
      upscale: renderImageUpscaleForm,
      background: renderImageBackgroundForm,
    };
    return `
      ${pageHeader('Image', 'Generate, edit, upscale and cut out backgrounds.')}
      <div class="stack">
        <div class="tabs">
          ${Object.entries(IMAGE_TOOLS)
            .map(([key, label]) => `<button class="tab ${active === key ? 'active' : ''}" data-action="image-tab" data-id="${key}">${label}</button>`)
            .join('')}
        </div>
        ${(forms[active] || forms.generate)()}
        <section class="card">
          <h2 data-runs-heading>${runsHeading()}</h2>
          <div data-runs>${imageRunsMarkup()}</div>
        </section>
      </div>`;
  }

  function renderModels() {
    const type = state.ui.modelsType;
    const search = (state.ui.modelsSearch || '').toLowerCase();
    const filtered = modelsByType(type).filter((model) => {
      if (!search) return true;
      const haystack = `${model.id} ${model.model_spec?.name || ''} ${(model.model_spec?.traits || []).join(' ')} ${model.model_spec?.privacy || ''}`.toLowerCase();
      return haystack.includes(search);
    });

    return `
      ${pageHeader('Models', `${catalog.models.length} models in the live Venice catalog.`, '<button class="btn small" data-action="refresh-catalog">Refresh</button>')}
      <div class="stack">
        <section class="card">
          <div class="grid-2">
            <label class="field"><span>Type</span><select data-path="ui.modelsType">${MODEL_TYPES.map((value) => `<option value="${value}" ${type === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
            <label class="field"><span>Search</span><input data-path="ui.modelsSearch" value="${escapeHtml(state.ui.modelsSearch)}" placeholder="id, name, trait, privacy" /></label>
          </div>
        </section>
        ${filtered
          .map((model) => {
            const spec = model.model_spec || {};
            const caps = spec.capabilities || {};
            const chips = Object.entries({
              vision: caps.supportsVision,
              reasoning: caps.supportsReasoning,
              web: caps.supportsWebSearch,
              tools: caps.supportsFunctionCalling,
              e2ee: caps.supportsE2EE,
              tee: caps.supportsTeeAttestation,
            })
              .filter(([, on]) => on)
              .map(([label]) => `<span class="chip">${label}</span>`)
              .join('');
            return `
              <article class="card model-card">
                <div class="row between">
                  <div>
                    <strong>${escapeHtml(spec.name || model.id)}</strong>
                    <code class="muted tiny">${escapeHtml(model.id)}</code>
                  </div>
                  <span class="chip ${spec.privacy === 'private' ? 'good' : ''}">${escapeHtml(spec.privacy || model.type)}</span>
                </div>
                ${spec.description ? `<p class="muted small">${escapeHtml(truncate(spec.description, 220))}</p>` : ''}
                <div class="row wrap">
                  <span class="chip">${escapeHtml(model.type)}</span>
                  ${chips}
                  ${(spec.traits || []).map((trait) => `<span class="chip">${escapeHtml(trait)}</span>`).join('')}
                </div>
              </article>`;
          })
          .join('') || '<p class="empty">No models match.</p>'}
      </div>`;
  }

  function renderDocs() {
    return `
      ${pageHeader('API reference', 'A local summary of the Venice endpoints this app talks to.')}
      <div class="stack">
        <section class="card">
          <h2>${escapeHtml(docOverview.title)}</h2>
          <ul>${docOverview.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
        </section>
        ${endpointGroups
          .map(
            (group) => `
          <section class="card">
            <h2>${escapeHtml(group.title)}</h2>
            <div class="table-wrap"><table><tbody>
              ${group.endpoints.map(([endpoint, description]) => `<tr><td><code>${escapeHtml(endpoint)}</code></td><td>${escapeHtml(description)}</td></tr>`).join('')}
            </tbody></table></div>
          </section>`
          )
          .join('')}
        <section class="card">
          <h2>Error codes</h2>
          <div class="table-wrap"><table><tbody>${errorCodes.map(([code, description]) => `<tr><td><strong>${escapeHtml(code)}</strong></td><td>${escapeHtml(description)}</td></tr>`).join('')}</tbody></table></div>
        </section>
        <section class="card">
          <h2>Response headers</h2>
          <div class="table-wrap"><table><tbody>${responseHeaders.map(([name, description]) => `<tr><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(description)}</td></tr>`).join('')}</tbody></table></div>
        </section>
        ${rateLimitTables
          .map(
            (table) => `
          <section class="card">
            <h2>${escapeHtml(table.title)}</h2>
            <div class="table-wrap"><table>
              <thead><tr>${table.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead>
              <tbody>${table.rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div>
          </section>`
          )
          .join('')}
        <section class="card">
          <h2>Implementation notes</h2>
          <ul>${implementationNotes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>
        </section>
      </div>`;
  }

  function renderSettings() {
    const balances = catalog.balances;
    return `
      ${pageHeader('Settings', 'API key, storage and local data.')}
      <div class="stack">
        <section class="card">
          <h2>Venice API key</h2>
          <label class="field">
            <span>Key</span>
            <input type="password" data-path="apiKey" value="${escapeHtml(state.apiKey)}" placeholder="Paste your Venice API key" autocomplete="off" />
          </label>
          <p class="muted small">The key is kept in this browser only and sent straight to api.venice.ai. There is no server in between.</p>
          <div class="row">
            <button class="btn primary" data-action="refresh-catalog">Connect and load catalog</button>
            <a class="btn" href="https://venice.ai/settings/api" target="_blank" rel="noreferrer noopener">Get a key</a>
          </div>
          ${catalog.lastLoadedAt ? `<p class="muted tiny">${catalog.models.length} models loaded ${escapeHtml(formatDateTime(catalog.lastLoadedAt))}</p>` : ''}
          ${balances ? `<p class="muted tiny">Balance: ${balances.USD !== undefined ? `$${balances.USD.toFixed(2)} USD` : ''} ${balances.DIEM !== undefined ? `· ${balances.DIEM.toFixed(2)} DIEM` : ''}</p>` : ''}
        </section>

        <section class="card">
          <h2>Behaviour</h2>
          <div class="toggle-list">
            <label class="toggle-row"><input type="checkbox" data-path="settings.sendOnEnter" ${state.settings.sendOnEnter ? 'checked' : ''} /><span class="toggle-copy"><strong>Enter sends</strong><em>Shift+Enter inserts a newline</em></span></label>
            <label class="toggle-row"><input type="checkbox" data-path="settings.showThinking" ${state.settings.showThinking ? 'checked' : ''} /><span class="toggle-copy"><strong>Show reasoning</strong><em>Collapsible thought process above answers</em></span></label>
            <label class="toggle-row"><input type="checkbox" data-path="settings.persistKey" ${state.settings.persistKey ? 'checked' : ''} /><span class="toggle-copy"><strong>Remember API key</strong><em>Stores it in localStorage</em></span></label>
            <label class="toggle-row"><input type="checkbox" data-path="settings.saveHistory" ${state.settings.saveHistory ? 'checked' : ''} /><span class="toggle-copy"><strong>Save history</strong><em>Chats, image runs and video jobs</em></span></label>
            <label class="toggle-row"><input type="checkbox" data-path="settings.autoPollVideoJobs" ${state.settings.autoPollVideoJobs ? 'checked' : ''} /><span class="toggle-copy"><strong>Auto-poll video jobs</strong></span></label>
          </div>
        </section>

        <section class="card">
          <h2>Local data</h2>
          <div class="row">
            <button class="btn" data-action="export-state">Export</button>
            <button class="btn" data-action="clear-chats">Delete all chats</button>
            <button class="btn danger" data-action="reset-state">Reset everything</button>
          </div>
          <p class="muted tiny">${state.history.chats.length} chats · ${state.history.imageRuns.length} image runs · ${state.history.videoJobs.length} video jobs</p>
        </section>

        <section class="card">
          <h2>App version</h2>
          <p class="muted small" data-ref="version">Checking…</p>
          <div class="row">
            <button class="btn" data-action="check-update">Check for updates</button>
          </div>
        </section>
      </div>`;
  }

  /* --------------------------------------------------------- live sections */

  function runningImageCount() {
    return state.history.imageRuns.filter((run) => run.status === 'running').length;
  }

  function runsHeading() {
    const running = runningImageCount();
    return `Runs${running ? ` · ${running} running` : ''}`;
  }

  function elapsedLabel(since) {
    const seconds = Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 1000));
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }

  function imageRunsMarkup() {
    if (!state.history.imageRuns.length) return '<p class="empty">No image runs yet.</p>';
    return state.history.imageRuns
      .map((run) => {
        const running = run.status === 'running';
        const urls = (run.imageRefs || []).map((id) => imageCache.get(id)).filter(Boolean);
        const lost = !running && !urls.length && !run.error && run.status !== 'stopped';
        return `
          <article class="run" data-run="${run.id}">
            <div class="run-head">
              <span class="run-title">${escapeHtml(run.kind)} · ${escapeHtml(run.model)}</span>
              ${running ? `<span class="run-live"><span class="dots"><i></i><i></i><i></i></span><span data-elapsed="${run.createdAt}">${elapsedLabel(run.createdAt)}</span></span>` : ''}
              ${run.status === 'error' ? '<span class="chip bad">failed</span>' : ''}
              ${run.status === 'stopped' ? '<span class="chip">stopped</span>' : ''}
              <span class="run-spacer"></span>
              <span class="muted tiny">${escapeHtml(formatDateTime(run.createdAt))}</span>
              ${running ? `<button class="link-btn" data-action="stop-image" data-id="${run.id}">Stop</button>` : ''}
              <button class="link-btn danger" data-action="remove-image" data-id="${run.id}">Remove</button>
            </div>
            ${run.prompt ? `<p class="run-prompt">${escapeHtml(truncate(run.prompt, 140))}</p>` : ''}
            ${run.error ? `<p class="message-error">${escapeHtml(run.error)}</p>` : ''}
            ${lost ? '<p class="muted tiny">Images were cleared from local storage.</p>' : ''}
            ${urls.length
              ? `<div class="thumbs">${urls
                  .map(
                    (url, index) => `
                      <figure class="thumb">
                        <a href="${url}" target="_blank" rel="noreferrer noopener"><img src="${url}" alt="Result ${index + 1}" loading="lazy" /></a>
                        <button class="thumb-dl" data-action="download-image" data-id="${run.id}:${index}" title="Download">Download</button>
                      </figure>`
                  )
                  .join('')}</div>`
              : ''}
          </article>`;
      })
      .join('');
  }

  function videoJobsMarkup() {
    if (!state.history.videoJobs.length) return '<p class="empty">No video jobs yet.</p>';
    return state.history.videoJobs
      .map(
        (item) => `
          <article class="history-row">
            <div class="row between">
              <strong>${escapeHtml(item.model)}</strong>
              <span class="chip ${item.status === 'COMPLETED' ? 'good' : item.status === 'ERROR' ? 'bad' : 'warn'}">${escapeHtml(item.status)}</span>
            </div>
            <p class="muted small">${escapeHtml(truncate(item.prompt, 120))}</p>
            <p class="muted tiny">${escapeHtml(item.queueId)} · ${escapeHtml(formatDateTime(item.createdAt))}</p>
            ${item.downloadUrl ? `<video src="${item.downloadUrl}" controls playsinline></video>` : ''}
            ${item.lastError ? `<p class="message-error">${escapeHtml(item.lastError)}</p>` : ''}
            <div class="row">
              <button class="btn small" data-action="poll-video" data-id="${item.id}">Poll</button>
              ${item.downloadUrl ? `<button class="btn small" data-action="download-video" data-id="${item.id}">Download</button>` : ''}
              <button class="btn small" data-action="cleanup-video" data-id="${item.id}">Cleanup</button>
              <button class="btn small danger" data-action="remove-video" data-id="${item.id}">Remove</button>
            </div>
          </article>`
      )
      .join('');
  }

  // Repaint one section only — a full render would wipe out whatever the user
  // is typing in the form above it.
  function renderSection(selector, html) {
    const node = root?.querySelector(selector);
    if (!node) return;
    node.innerHTML = html;
    bind(node);
  }

  function renderImageRuns() {
    renderSection('[data-runs]', imageRunsMarkup());
    const heading = root?.querySelector('[data-runs-heading]');
    if (heading) heading.textContent = runsHeading();
    syncElapsedTicker();
  }

  function renderVideoJobs() {
    renderSection('[data-jobs]', videoJobsMarkup());
  }

  // One shared interval keeps every running row's elapsed time honest.
  function syncElapsedTicker() {
    const needed = runningImageCount() > 0;
    if (needed && !runtime.elapsedTimer) {
      runtime.elapsedTimer = window.setInterval(() => {
        root?.querySelectorAll('[data-elapsed]').forEach((node) => {
          node.textContent = elapsedLabel(node.dataset.elapsed);
        });
      }, 1000);
    } else if (!needed && runtime.elapsedTimer) {
      window.clearInterval(runtime.elapsedTimer);
      runtime.elapsedTimer = null;
    }
  }

  /* ------------------------------------------------------------- plumbing */

  function markup(view) {
    if (view === 'image') return renderImage();
    if (view === 'video') return renderVideo();
    if (view === 'models') return renderModels();
    if (view === 'docs') return renderDocs();
    return renderSettings();
  }

  const RERENDER_PATHS = new Set([
    'forms.video.generationType',
    'forms.video.model',
    'forms.imageGenerate.model',
    'ui.modelsType',
    'ui.modelsSearch',
  ]);

  function bind(scope = root) {
    scope.querySelectorAll('[data-path]').forEach((node) => {
      const path = node.dataset.path;
      const eventName = node.type === 'checkbox' ? 'change' : 'input';
      node.addEventListener(eventName, () => {
        setByPath(path, node.type === 'checkbox' ? node.checked : node.value);
        if (path === 'forms.video.generationType') syncVideoForType();
        if (path === 'forms.video.model') syncVideoForModel();
        if (path === 'forms.imageGenerate.model') syncImageGenerateForModel();
        save();
        ctx.onStateChanged?.(path);
        if (RERENDER_PATHS.has(path)) render();
      });
    });

    scope.querySelectorAll('[data-upload]').forEach((input) => {
      input.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setByPath(input.dataset.upload, await fileToDataUrl(file));
        if (input.dataset.uploadName) setByPath(input.dataset.uploadName, file.name);
        save();
        render();
      });
    });

    scope.querySelectorAll('[data-paste-target]').forEach((node) => {
      node.addEventListener('paste', async (event) => {
        const item = Array.from(event.clipboardData?.items || []).find((entry) => entry.type?.startsWith('image/'));
        if (!item) return;
        const file = item.getAsFile();
        if (!file) return;
        event.preventDefault();
        setByPath(node.dataset.pasteTarget, await fileToDataUrl(file));
        if (node.dataset.pasteName) setByPath(node.dataset.pasteName, file.name || 'pasted image');
        save();
        render();
      });
    });

    scope.querySelectorAll('[data-action]').forEach((node) => {
      node.addEventListener('click', () => handleAction(node.dataset.action, node.dataset.id));
    });

    if (state.ui.activeView === 'settings') ctx.reportVersion?.(root.querySelector('[data-ref="version"]'));
  }

  async function handleAction(action, id) {
    switch (action) {
      case 'image-tab':
        state.ui.activeImageTool = id;
        save();
        return render();
      case 'refresh-catalog':
        return refreshCatalog();
      case 'quote-video':
        return quoteVideo();
      case 'queue-video':
        return queueVideo();
      case 'poll-video':
        return pollVideo(id);
      case 'cleanup-video':
        return cleanupVideo(id);
      case 'remove-video':
        clearPoll(id);
        state.history.videoJobs = removeHistoryItem(state.history.videoJobs, id);
        save();
        return renderVideoJobs();
      case 'download-video': {
        const item = state.history.videoJobs.find((entry) => entry.id === id);
        if (item?.downloadUrl) triggerDownload(item.downloadUrl, `${item.model}-${item.queueId}.mp4`);
        return undefined;
      }
      case 'run-image-generate':
        return runImageGenerate();
      case 'run-image-edit':
        return runImageEdit();
      case 'run-image-multi':
        return runImageMultiEdit();
      case 'run-image-upscale':
        return runImageUpscale();
      case 'run-image-background':
        return runBackgroundRemove();
      case 'stop-image':
        runtime.imageAborts.get(id)?.abort();
        return undefined;
      case 'remove-image': {
        runtime.imageAborts.get(id)?.abort();
        const run = state.history.imageRuns.find((entry) => entry.id === id);
        if (run?.imageRefs?.length) {
          run.imageRefs.forEach((ref) => imageCache.delete(ref));
          deleteImages(run.imageRefs);
        }
        state.history.imageRuns = removeHistoryItem(state.history.imageRuns, id);
        save();
        return renderImageRuns();
      }
      case 'download-image': {
        const [runId, index] = id.split(':');
        const run = state.history.imageRuns.find((entry) => entry.id === runId);
        const url = imageCache.get(run?.imageRefs?.[Number(index)]);
        if (!url) return setStatus('warning', 'That image is no longer stored locally.');
        const extension = run.format === 'jpeg' ? 'jpg' : run.format || 'png';
        triggerDownload(url, `venice-${run.kind}-${Number(index) + 1}.${extension}`);
        return undefined;
      }
      case 'export-state':
        downloadText(`venice-studio-${Date.now()}.json`, JSON.stringify(state, null, 2));
        return undefined;
      case 'clear-chats':
        state.history.chats = [];
        state.ui.activeChatId = '';
        save();
        ctx.onSessionsChanged?.();
        setStatus('success', 'All chats deleted.');
        return render();
      case 'reset-state':
        return ctx.resetState?.();
      case 'check-update':
        return ctx.checkForUpdate?.(true);
      default:
        return undefined;
    }
  }

  function triggerDownload(url, filename) {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  }

  function render() {
    if (!root) return;
    root.innerHTML = markup(state.ui.activeView);
    bind();
    syncElapsedTicker();
  }

  async function hydrateImages() {
    const missing = state.history.imageRuns
      .flatMap((run) => run.imageRefs || [])
      .filter((id) => !imageCache.has(id));
    if (!missing.length) return;
    const found = await getImages(missing);
    Object.entries(found).forEach(([id, value]) => imageCache.set(id, value));
    renderImageRuns();
  }

  function mount(container) {
    root = container;
    render();
    hydrateImages();
  }

  return { mount, render, applyCatalogDefaults, hydrateImages, runtime };
}
