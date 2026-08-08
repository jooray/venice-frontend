export const catalog = {
  models: [],
  traits: {},
  imageStyles: [],
  balances: null,
  lastLoadedAt: '',
  loading: false,
  error: '',
};

export function modelsByType(type = 'all') {
  return type === 'all' ? catalog.models : catalog.models.filter((model) => model.type === type);
}

export function modelById(id) {
  return catalog.models.find((model) => model.id === id) || null;
}

export function textModels() {
  return modelsByType('text');
}

export function imageModels() {
  return modelsByType('image');
}

export function inpaintModels() {
  return modelsByType('inpaint');
}

export function videoModels() {
  return modelsByType('video').filter((model) => model.model_spec?.constraints?.model_type);
}

export function videoModelsFor(generationType) {
  return videoModels().filter((model) => model.model_spec?.constraints?.model_type === generationType);
}

export function modelName(id) {
  return modelById(id)?.model_spec?.name || id || 'Select a model';
}

export function capabilities(id) {
  return modelById(id)?.model_spec?.capabilities || {};
}

export function supports(id, capability) {
  return Boolean(capabilities(id)[capability]);
}

export function contextLabel(model) {
  const tokens = model?.model_spec?.availableContextTokens || model?.context_length;
  if (!tokens) return '';
  if (tokens >= 1000000) return `${Math.round(tokens / 100000) / 10}M ctx`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K ctx`;
  return `${tokens} ctx`;
}

export function priceLabel(model) {
  const input = model?.model_spec?.pricing?.input?.usd;
  const output = model?.model_spec?.pricing?.output?.usd;
  if (input === undefined && output === undefined) return '';
  return `$${input ?? '?'}/$${output ?? '?'} per M`;
}

export function firstAvailableModel(list, fallback = '') {
  return list[0]?.id || fallback;
}

export function hasModel(list, id) {
  return list.some((model) => model.id === id);
}

export function pickAllowedValue(current, allowed, fallback = '') {
  if (!allowed?.length) return fallback;
  if (allowed.includes(current)) return current;
  return allowed[0] || fallback;
}

/**
 * Ranks text models for the picker: the account default first, then vision and
 * reasoning models, then everything else alphabetically.
 */
export function rankedTextModels() {
  const preferred = new Set(Object.values(catalog.traits || {}));
  return [...textModels()].sort((left, right) => {
    const leftScore = (preferred.has(left.id) ? -2 : 0) + (left.model_spec?.capabilities?.supportsVision ? -1 : 0);
    const rightScore = (preferred.has(right.id) ? -2 : 0) + (right.model_spec?.capabilities?.supportsVision ? -1 : 0);
    if (leftScore !== rightScore) return leftScore - rightScore;
    return (left.model_spec?.name || left.id).localeCompare(right.model_spec?.name || right.id);
  });
}

export function traitLabelsFor(id) {
  return Object.entries(catalog.traits || {})
    .filter(([, value]) => value === id)
    .map(([key]) => key.replaceAll('_', ' '));
}
