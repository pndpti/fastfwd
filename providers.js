// Shared by the popup and the service worker.
// kind 'anthropic' uses the Messages API; kind 'openai' uses any OpenAI-compatible /chat/completions.
export const PROVIDERS = {
  anthropic:  { name: 'Anthropic',     kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1',  model: '', keyHint: 'sk-ant-…' },
  openai:     { name: 'OpenAI',        kind: 'openai', baseUrl: 'https://api.openai.com/v1',            model: '',      keyHint: 'sk-…' },
  gemini:     { name: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '', keyHint: 'AIza…' },
  openrouter: { name: 'OpenRouter',    kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1',         model: '', keyHint: 'sk-or-…' },
  groq:       { name: 'Groq',          kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1',       model: '', keyHint: 'gsk_…' },
  mistral:    { name: 'Mistral',       kind: 'openai', baseUrl: 'https://api.mistral.ai/v1',            model: '', keyHint: '' },
  deepseek:   { name: 'DeepSeek',      kind: 'openai', baseUrl: 'https://api.deepseek.com/v1',          model: '',    keyHint: 'sk-…' },
  xai:        { name: 'xAI',           kind: 'openai', baseUrl: 'https://api.x.ai/v1',                  model: '',      keyHint: 'xai-…' },
  ollama:     { name: 'Ollama (local)', kind: 'openai', baseUrl: 'http://localhost:11434/v1',           model: '',         keyHint: 'not needed', noKey: true },
  custom:     { name: 'Custom (OpenAI-compatible)', kind: 'openai', baseUrl: '',                        model: '',                 keyHint: 'optional' },
};

// Reads settings, migrating the old single `apiKey` field.
export async function loadSettings() {
  const s = await chrome.storage.local.get(['provider', 'providers', 'apiKey']);
  const providers = s.providers || {};
  if (s.apiKey && !providers.anthropic) providers.anthropic = { apiKey: s.apiKey };
  return { provider: s.provider || (providers.anthropic ? 'anthropic' : null), providers };
}

// Effective config for one provider: saved overrides on top of defaults.
export function resolve(id, providers) {
  const def = PROVIDERS[id] || PROVIDERS.anthropic;
  const saved = providers[id] || {};
  return {
    id, ...def,
    apiKey: saved.apiKey || '',
    baseUrl: ((id === 'custom' && saved.baseUrl) || def.baseUrl).replace(/\/+$/, ''),
    model: saved.model || def.model,
  };
}
