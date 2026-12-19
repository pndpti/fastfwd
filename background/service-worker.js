// Summarization runs here so it finishes (and is saved) even if the popup closes.
import { loadSettings, resolve } from '../providers.js';

// Runs inside the YouTube tab (MAIN world). Re-fetches the watch page so data is
// fresh even after YouTube's in-page navigation, then pulls the caption track.
async function extractVideo(videoId) {
  const html = await (await fetch(`/watch?v=${videoId}`, { credentials: 'include' })).text();
  const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});(?:var|<\/script>)/s);
  if (!m) throw new Error('Could not read video data from YouTube.');
  const pr = JSON.parse(m[1]);
  const d = pr.videoDetails || {};
  const pick = tracks => tracks.find(t => t.languageCode?.startsWith('en') && t.kind !== 'asr')
    || tracks.find(t => t.languageCode?.startsWith('en')) || tracks[0];
  const line = (ms, text) => {
    const s = Math.floor((ms || 0) / 1000);
    return `[${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}] ${text.replace(/\n/g, ' ').trim()}`;
  };
  // Web caption URLs (exp=xpe) now return an empty body without the player's PO token,
  // so treat empty as "no transcript" rather than crashing on .json().
  const fetchTrack = async track => {
    if (!track) return '';
    const u = new URL(track.baseUrl, location.origin);
    u.searchParams.set('fmt', 'json3');
    const body = await (await fetch(u)).text();
    if (!body) return '';
    return (JSON.parse(body).events || []).filter(e => e.segs)
      .map(e => line(e.tStartMs, e.segs.map(x => x.utf8).join('')))
      .filter(l => !/\]\s*$/.test(l)).join('\n');
  };
  let transcript = '';
  try { transcript = await fetchTrack(pick(pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [])); } catch (_) {}
  // Fallback: ask the player endpoint as a mobile app; its caption URLs don't need a PO token.
  for (const client of [{ clientName: 'ANDROID', clientVersion: '20.10.38' }, { clientName: 'IOS', clientVersion: '20.10.4' }]) {
    if (transcript) break;
    try {
      const r = await fetch('/youtubei/v1/player?prettyPrint=false', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, context: { client: { ...client, hl: 'en' } } }),
      });
      const j = await r.json();
      transcript = await fetchTrack(pick(j.captions?.playerCaptionsTracklistRenderer?.captionTracks || []));
    } catch (_) { /* try next client, then fall back to description */ }
  }
  return {
    videoId, title: d.title || 'Untitled', channel: d.author || '',
    lengthSeconds: Number(d.lengthSeconds || 0), description: d.shortDescription || '', transcript,
  };
}

const SYSTEM = 'You summarize YouTube videos. tldr: 2-3 sentences. keyPoints: 4-8 concise bullets. timestamps: up to 8 key moments (mm:ss) taken from the transcript; empty if none.';
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['tldr', 'keyPoints', 'timestamps'],
  properties: {
    tldr: { type: 'string' },
    keyPoints: { type: 'array', items: { type: 'string' } },
    timestamps: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['time', 'label'],
      properties: { time: { type: 'string' }, label: { type: 'string' } } } },
  },
};

function userPrompt(v) {
  const source = v.transcript
    ? `Transcript (with timestamps):\n${v.transcript}`
    : `No transcript available. Description:\n${v.description}`;
  return `Title: ${v.title}\nChannel: ${v.channel}\n\n${source}`;
}

// Tolerates code fences or prose around the JSON object.
function parseJson(text) {
  const t = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(t); } catch (_) {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('The model did not return valid JSON.');
}

function normalize(o) {
  return {
    tldr: String(o.tldr || ''),
    keyPoints: Array.isArray(o.keyPoints) ? o.keyPoints.map(String) : [],
    timestamps: Array.isArray(o.timestamps) ? o.timestamps.filter(t => t && t.time).map(t => ({ time: String(t.time), label: String(t.label || '') })) : [],
  };
}

async function callAnthropic(cfg, v) {
  const res = await fetch(`${cfg.baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: 16000,
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: userPrompt(v) }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `API error ${res.status}`);
  if (data.stop_reason === 'refusal') throw new Error('The model declined to summarize this video.');
  return parseJson((data.content || []).filter(b => b.type === 'text').map(b => b.text).join(''));
}

async function callOpenAICompatible(cfg, v) {
  const headers = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  if (cfg.id === 'openrouter') headers['X-Title'] = 'fastfwd';
  const body = {
    model: cfg.model,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: `${SYSTEM}\nRespond with only a JSON object matching this schema:\n${JSON.stringify(SCHEMA)}` },
      { role: 'user', content: userPrompt(v) },
    ],
  };
  const post = b => fetch(`${cfg.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(b) });
  let res = await post(body);
  // Some servers reject response_format; retry once without it.
  if (res.status === 400) { delete body.response_format; res = await post(body); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || data?.message || `API error ${res.status}`);
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('The model returned an empty response.');
  return parseJson(typeof text === 'string' ? text : text.map(p => p.text || '').join(''));
}

async function summarize(tabId, videoId) {
  const { provider, providers } = await loadSettings();
  if (!provider) throw new Error('Choose a provider and add your API key in Settings (⚙) first.');
  const cfg = resolve(provider, providers);
  if (!cfg.baseUrl) throw new Error(`Set a base URL for ${cfg.name} in Settings (⚙) first.`);
  if (!cfg.model) throw new Error(`Set a model for ${cfg.name} in Settings (⚙) first.`);
  if (!cfg.apiKey && cfg.id !== 'custom' && !cfg.noKey) throw new Error(`Add your ${cfg.name} API key in Settings (⚙) first.`);
  const [{ result: video }] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: extractVideo, args: [videoId],
  });
  const summary = normalize(await (cfg.kind === 'anthropic' ? callAnthropic : callOpenAICompatible)(cfg, video));
  const entry = {
    id: `${videoId}-${Date.now()}`, videoId, title: video.title, channel: video.channel,
    lengthSeconds: video.lengthSeconds, hadTranscript: !!video.transcript,
    createdAt: Date.now(), provider: cfg.name, model: cfg.model, ...summary,
  };
  const { history = [] } = await chrome.storage.local.get('history');
  await chrome.storage.local.set({ history: [entry, ...history].slice(0, 500) });
  return entry;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type !== 'SUMMARIZE') return;
  summarize(msg.tabId, msg.videoId)
    .then(entry => sendResponse({ ok: true, entry }))
    .catch(err => sendResponse({ ok: false, error: String(err.message || err) }));
  return true;
});
