const BASE_URL = 'https://api.venice.ai/api/v1';

function buildApiError(response, payload, contentType) {
  const message =
    payload?.error ||
    payload?.message ||
    payload?.detail ||
    `Request failed (${response.status})`;
  const error = new Error(message);
  error.status = response.status;
  error.payload = payload;
  error.contentType = contentType;
  return error;
}

export function formatApiError(error) {
  if (!error) return 'Unknown error';
  const lines = [error.message || 'Unknown error'];
  if (error.payload?.suggested_prompt) {
    lines.push(`Suggested prompt: ${error.payload.suggested_prompt}`);
  }
  if (error.payload?.details) {
    try {
      lines.push(`Details: ${JSON.stringify(error.payload.details)}`);
    } catch {
      lines.push('Details were returned but could not be formatted.');
    }
  }
  if (error.status) {
    lines.push(`HTTP ${error.status}`);
  }
  return lines.join(' · ');
}

export function imageItemToDataUrl(item, fallbackMime = 'image/png') {
  if (!item) return null;
  if (typeof item === 'string') {
    if (item.startsWith('data:')) return item;
    if (item.startsWith('http://') || item.startsWith('https://')) return item;
    return `data:${fallbackMime};base64,${item}`;
  }
  if (item.url) return item.url;
  if (item.b64_json) return `data:${fallbackMime};base64,${item.b64_json}`;
  return null;
}

export function base64ToBlobUrl(base64, mime = 'image/png') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

export class VeniceApi {
  constructor(getApiKey) {
    this.getApiKey = getApiKey;
  }

  buildHeaders(extraHeaders = {}, hasBody = false) {
    const headers = new Headers(extraHeaders);
    const apiKey = this.getApiKey?.()?.trim();
    if (apiKey) headers.set('Authorization', `Bearer ${apiKey}`);
    if (hasBody && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return headers;
  }

  async request(path, options = {}) {
    const {
      method = 'GET',
      query,
      body,
      headers = {},
      signal,
    } = options;

    const url = new URL(`${BASE_URL}${path}`);
    if (query) {
      Object.entries(query).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        url.searchParams.set(key, value);
      });
    }

    const hasJsonBody = body !== undefined && !(body instanceof FormData) && typeof body !== 'string';
    const response = await fetch(url, {
      method,
      headers: this.buildHeaders(headers, body !== undefined && !(body instanceof FormData) && !headers['Content-Type']),
      signal,
      body:
        body === undefined
          ? undefined
          : body instanceof FormData || typeof body === 'string'
            ? body
            : JSON.stringify(body),
    });

    const contentType = response.headers.get('content-type') || '';
    let payload;

    if (contentType.includes('application/json') || contentType.includes('+json')) {
      payload = await response.json().catch(() => ({}));
    } else {
      payload = await response.blob();
    }

    if (!response.ok) {
      throw buildApiError(response, payload, contentType);
    }

    return {
      data: payload,
      headers: response.headers,
      response,
      contentType,
      hasJsonBody,
    };
  }

  getModels(type = 'all') {
    return this.request('/models', { query: { type } });
  }

  getModelTraits(type = 'text') {
    return this.request('/models/traits', { query: { type } });
  }

  getCompatibilityMapping() {
    return this.request('/models/compatibility_mapping');
  }

  getImageStyles() {
    return this.request('/image/styles');
  }

  quoteVideo(payload) {
    return this.request('/video/quote', { method: 'POST', body: payload });
  }

  queueVideo(payload) {
    return this.request('/video/queue', { method: 'POST', body: payload });
  }

  retrieveVideo(payload) {
    return this.request('/video/retrieve', { method: 'POST', body: payload });
  }

  completeVideo(payload) {
    return this.request('/video/complete', { method: 'POST', body: payload });
  }

  generateImage(payload, options = {}) {
    return this.request('/image/generate', { method: 'POST', body: payload, signal: options.signal });
  }

  editImage(payload, options = {}) {
    return this.request('/image/edit', { method: 'POST', body: payload, signal: options.signal });
  }

  multiEditImage(payload, options = {}) {
    return this.request('/image/multi-edit', { method: 'POST', body: payload, signal: options.signal });
  }

  upscaleImage(payload, options = {}) {
    return this.request('/image/upscale', { method: 'POST', body: payload, signal: options.signal });
  }

  backgroundRemove(payload, options = {}) {
    return this.request('/image/background-remove', { method: 'POST', body: payload, signal: options.signal });
  }

  createChatCompletion(payload) {
    return this.request('/chat/completions', { method: 'POST', body: payload });
  }

  async streamChatCompletion(payload, options = {}) {
    const { signal, onChunk } = options;
    const url = new URL(`${BASE_URL}/chat/completions`);
    const response = await fetch(url, {
      method: 'POST',
      headers: this.buildHeaders({}, true),
      signal,
      body: JSON.stringify({ ...payload, stream: true }),
    });

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      let payloadError = {};
      if (contentType.includes('application/json') || contentType.includes('+json')) {
        payloadError = await response.json().catch(() => ({}));
      } else {
        payloadError = { error: await response.text().catch(() => 'Streaming request failed.') };
      }
      throw buildApiError(response, payloadError, contentType);
    }

    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastChunk = null;

    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let separatorIndex = buffer.indexOf('\n\n');
      while (separatorIndex !== -1) {
        const rawEvent = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        const dataLines = rawEvent
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());

        for (const line of dataLines) {
          if (!line) continue;
          if (line === '[DONE]') {
            return { response, contentType, lastChunk };
          }
          const chunk = JSON.parse(line);
          lastChunk = chunk;
          if (onChunk) onChunk(chunk);
        }

        separatorIndex = buffer.indexOf('\n\n');
      }
    }

    return { response, contentType, lastChunk };
  }
}
