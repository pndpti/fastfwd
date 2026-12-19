// Summarization runs here so it finishes (and is saved) even if the popup closes.
const MODEL = 'claude-opus-5-5';

// Runs inside the YouTube tab (MAIN world). Re-fetches the watch page so data is
// fresh even after YouTube's in-page navigation, then pulls the caption track.
async function extractVideo(videoId) {
  const html = await (await fetch(`/watch?v=${videoId}`, { credentials: 'include' })).text();
  const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});(?:var|<\/script>)/s);
  if (!m) throw new Error('Could not read video data from YouTube.');
  const pr = JSON.parse(m[1]);
  const d = pr.videoDetails || {};
  const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const track = tracks.find(t => t.languageCode?.startsWith('en') && t.kind !== 'asr')
    || tracks.find(t => t.languageCode?.startsWith('en')) || tracks[0];
  let transcript = '';
  if (track) {
    try {
      const j = await (await fetch(track.baseUrl + '&fmt=json3')).json();
      transcript = (j.events || []).filter(e => e.segs).map(e => {
        const s = Math.floor((e.tStartMs || 0) / 1000);
        const ts = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        return `[${ts}] ${e.segs.map(x => x.utf8).join('').replace(/\n/g, ' ')}`;
      }).join('\n');
    } catch (_) { /* fall back to description */ }
  }
  return {
    videoId, title: d.title || 'Untitled', channel: d.author || '',
    lengthSeconds: Number(d.lengthSeconds || 0), description: d.shortDescription || '', transcript,
  };
}

async function callClaude(apiKey, v) {
  const source = v.transcript
    ? `Transcript (with timestamps):\n${v.transcript}`
    : `No transcript available. Description:\n${v.description}`;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object', additionalProperties: false,
            required: ['tldr', 'keyPoints', 'timestamps'],
            properties: {
              tldr: { type: 'string' },
              keyPoints: { type: 'array', items: { type: 'string' } },
              timestamps: { type: 'array', items: {
                type: 'object', additionalProperties: false, required: ['time', 'label'],
                properties: { time: { type: 'string' }, label: { type: 'string' } } } },
            },
          },
        },
      },
      system: 'You summarize YouTube videos. tldr: 2-3 sentences. keyPoints: 4-8 concise bullets. timestamps: up to 8 key moments (mm:ss) taken from the transcript; empty if none.',
      messages: [{ role: 'user', content: `Title: ${v.title}\nChannel: ${v.channel}\n\n${source}` }],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `API error ${res.status}`);
  if (data.stop_reason === 'refusal') throw new Error('The model declined to summarize this video.');
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  return JSON.parse(text);
}

async function summarize(tabId, videoId) {
  const { apiKey } = await chrome.storage.local.get('apiKey');
  if (!apiKey) throw new Error('Add your Anthropic API key in Settings (⚙) first.');
  const [{ result: video }] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: extractVideo, args: [videoId],
  });
  const summary = await callClaude(apiKey, video);
  const entry = {
    id: `${videoId}-${Date.now()}`, videoId, title: video.title, channel: video.channel,
    lengthSeconds: video.lengthSeconds, hadTranscript: !!video.transcript,
    createdAt: Date.now(), ...summary,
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
