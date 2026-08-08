import { createId } from './state.js';
import { putImage } from './blobstore.js';
import { imageItemToDataUrl } from './api.js';
import { catalog, modelsByType, imageModels, inpaintModels, videoModelsFor } from './catalog.js';

// Shared with the studio so agent-generated images render the same way.
export const toolImageCache = new Map();

/**
 * Tool schemas handed to the model. Everything here executes in this browser
 * against Venice's own endpoints — there is no agent backend.
 */
export const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the live web and get back result snippets with titles and URLs. Use for anything current, factual, or that you are unsure about.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query.' },
          limit: { type: 'integer', description: 'How many results to return (1-10). Defaults to 5.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: 'Fetch a web page and return its readable content as Markdown. Use after web_search to read a promising result in full.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The absolute URL to read.' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description:
        'Generate an image from a text prompt and show it to the user. Write a rich, detailed prompt describing subject, style and lighting.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Detailed description of the image.' },
          aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3', '3:4'], description: 'Defaults to 1:1.' },
          style_preset: { type: 'string', description: 'Optional Venice style preset name.' },
          model: { type: 'string', description: 'Optional image model id. Omit to use a good default.' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_image',
      description:
        'Edit the most recent image in this conversation using a text instruction, for example "make it night time" or "remove the hat".',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string', description: 'What to change about the image.' },
          model: { type: 'string', description: 'Optional edit model id. Omit for a good default.' },
        },
        required: ['instruction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'upscale_image',
      description: 'Upscale the most recent image in this conversation to a higher resolution.',
      parameters: {
        type: 'object',
        properties: { scale: { type: 'integer', enum: [2, 4], description: 'Upscale factor. Defaults to 2.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_video',
      description:
        'Generate a short video from a text prompt. Returns immediately with a queue id; the clip plays inline in the conversation once it finishes, a few minutes later.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Description of the video.' },
          duration: { type: 'string', description: 'Clip length such as "5s". Defaults to the model minimum.' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_models',
      description: 'List models available on Venice, optionally filtered by type and a search term. Reads the already-loaded catalogue; costs nothing.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['text', 'image', 'video', 'inpaint', 'tts', 'embedding'] },
          query: { type: 'string', description: 'Optional substring to match against id or name.' },
        },
      },
    },
  },
];

function pickImageModel(requested) {
  if (requested && imageModels().some((model) => model.id === requested)) return requested;
  const preferred = ['venice-sd35', 'flux-2-pro', 'krea-2-turbo'];
  const available = imageModels();
  return preferred.find((id) => available.some((model) => model.id === id)) || available[0]?.id;
}

function pickEditModel(requested) {
  const available = inpaintModels();
  if (requested && available.some((model) => model.id === requested)) return requested;
  const preferred = ['qwen-image-2-edit', 'qwen-edit', 'flux-2-max-edit'];
  return preferred.find((id) => available.some((model) => model.id === id)) || available[0]?.id;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// The newest image produced anywhere in this conversation.
export function latestImageRef(session) {
  return [...(session?.messages || [])]
    .reverse()
    .flatMap((message) => (message.steps || []).slice().reverse())
    .find((step) => step.imageRefs?.length)?.imageRefs?.[0];
}

async function storeImage(dataUrl) {
  const id = createId('img');
  toolImageCache.set(id, dataUrl);
  await putImage(id, dataUrl);
  return id;
}

/**
 * Runs one tool call. Always resolves — a thrown error becomes a text result
 * so the model can read it and recover rather than the whole turn dying.
 *
 * ctx: { api, state, session, signal, save }
 */
export async function executeTool(name, args, ctx) {
  const { api, state, session, signal } = ctx;

  try {
    switch (name) {
      case 'web_search': {
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 10);
        const result = await api.request('/augment/search', {
          method: 'POST',
          body: { query: args.query, limit },
          signal,
        });
        const results = (result.data?.results || []).slice(0, limit);
        if (!results.length) return { text: 'No results found.', summary: `No results for “${args.query}”` };
        return {
          text: results
            .map((entry, index) => `[${index + 1}] ${entry.title || 'Untitled'}\n${entry.url}\n${(entry.content || '').slice(0, 900)}`)
            .join('\n\n'),
          summary: `${results.length} results for “${args.query}”`,
          sources: results.map((entry) => ({ title: entry.title, url: entry.url })),
        };
      }

      case 'fetch_url': {
        const result = await api.request('/augment/scrape', { method: 'POST', body: { url: args.url }, signal });
        const content = result.data?.content || '';
        return {
          text: content.slice(0, 12000) || 'The page returned no readable content.',
          summary: new URL(args.url).hostname.replace(/^www\./, ''),
          sources: [{ title: args.url, url: args.url }],
        };
      }

      case 'generate_image': {
        const model = pickImageModel(args.model);
        if (!model) return { text: 'No image models are available.', summary: 'no image model', isError: true };
        const payload = {
          model,
          prompt: args.prompt,
          format: 'webp',
          safe_mode: false,
          aspect_ratio: args.aspect_ratio || '1:1',
        };
        if (args.style_preset && catalog.imageStyles.includes(args.style_preset)) {
          payload.style_preset = args.style_preset;
        }
        const result = await api.generateImage(payload, { signal });
        const items = result.data?.data || result.data?.images || [];
        const dataUrls = items.map((item) => imageItemToDataUrl(item, 'image/webp')).filter(Boolean);
        if (!dataUrls.length) return { text: 'The model returned no image.', summary: 'no image', isError: true };
        const imageRefs = [];
        for (const dataUrl of dataUrls) imageRefs.push(await storeImage(dataUrl));
        return {
          text: `Image generated with ${model} and shown to the user. Do not describe it in detail; just introduce it briefly.`,
          summary: model,
          imageRefs,
        };
      }

      case 'edit_image': {
        const ref = latestImageRef(session);
        const dataUrl = ref && toolImageCache.get(ref);
        if (!dataUrl) return { text: 'There is no image in this conversation to edit yet. Generate one first.', summary: 'nothing to edit', isError: true };
        const model = pickEditModel(args.model);
        if (!model) return { text: 'No image edit models are available.', summary: 'no edit model', isError: true };
        const result = await api.editImage({ modelId: model, prompt: args.instruction, image: dataUrl }, { signal });
        return {
          text: `Image edited with ${model} and shown to the user.`,
          summary: args.instruction.slice(0, 60),
          imageRefs: [await storeImage(await blobToDataUrl(result.data))],
        };
      }

      case 'upscale_image': {
        const ref = latestImageRef(session);
        const dataUrl = ref && toolImageCache.get(ref);
        if (!dataUrl) return { text: 'There is no image in this conversation to upscale yet.', summary: 'nothing to upscale', isError: true };
        const scale = Number(args.scale) || 2;
        const result = await api.upscaleImage({ image: dataUrl, scale, enhance: false }, { signal });
        return {
          text: `Image upscaled ${scale}x and shown to the user.`,
          summary: `${scale}x`,
          imageRefs: [await storeImage(await blobToDataUrl(result.data))],
        };
      }

      case 'generate_video': {
        const model = videoModelsFor('text-to-video')[0];
        if (!model) return { text: 'No text-to-video models are available.', summary: 'no video model', isError: true };
        const durations = model.model_spec?.constraints?.durations || [];
        const payload = {
          model: model.id,
          prompt: args.prompt,
          duration: durations.includes(args.duration) ? args.duration : durations[0] || '5s',
        };
        const result = await api.queueVideo(payload);
        const job = { queueId: result.data.queue_id, model: result.data.model };

        // Mirror it into the Video tab so it is not lost if the chat is closed.
        state.history.videoJobs = [
          {
            id: createId('video'),
            queueId: job.queueId,
            model: job.model,
            prompt: payload.prompt,
            createdAt: new Date().toISOString(),
            status: 'QUEUED',
            lastResponse: result.data,
            downloadUrl: '',
            objectUrl: '',
            lastError: '',
          },
          ...state.history.videoJobs,
        ].slice(0, 50);
        ctx.save?.();

        return {
          text: `Video queued as ${job.queueId} using ${job.model}. It renders in a few minutes and will play inline for the user automatically. Tell them it is generating and do not wait for it or call this tool again.`,
          summary: `${payload.duration} · ${job.model}`,
          videoJob: job,
        };
      }

      case 'list_models': {
        const list = (args.type ? modelsByType(args.type) : catalog.models).filter((model) => {
          if (!args.query) return true;
          const haystack = `${model.id} ${model.model_spec?.name || ''}`.toLowerCase();
          return haystack.includes(String(args.query).toLowerCase());
        });
        if (!list.length) return { text: 'No matching models.', summary: '0 models' };
        return {
          text: list
            .slice(0, 40)
            .map((model) => `${model.id} — ${model.model_spec?.name || ''} (${model.type})`)
            .join('\n'),
          summary: `${list.length} models`,
        };
      }

      default:
        return { text: `Unknown tool: ${name}`, summary: 'unknown tool', isError: true };
    }
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return { text: `Tool failed: ${error.message}`, summary: 'failed', isError: true };
  }
}

export const TOOL_LABELS = {
  web_search: 'Searching the web',
  fetch_url: 'Reading page',
  generate_image: 'Generating image',
  edit_image: 'Editing image',
  upscale_image: 'Upscaling image',
  generate_video: 'Generating video',
  list_models: 'Listing models',
};
