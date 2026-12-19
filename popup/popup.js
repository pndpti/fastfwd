import { PROVIDERS, loadSettings, resolve } from '../providers.js';
const $ = id => document.getElementById(id);
let current = null; // { tabId, videoId }

const fmtLen = s => !s ? '' : s >= 3600
  ? `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const ago = t => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toSec = t => t.split(':').map(Number).reduce((a, n) => a * 60 + n, 0);

function videoIdFrom(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const s = u.pathname.match(/^\/(shorts|live)\/([\w-]{11})/);
    return s ? s[2] : null;
  } catch { return null; }
}

function renderResult(e) {
  const card = $('resultCard');
  card.classList.remove('hidden', 'show', 'error-shake');
  void card.offsetWidth;
  card.classList.add('show');
  card.innerHTML = `
    <div class="section"><h3>TL;DR</h3><p>${esc(e.tldr)}</p></div>
    <div class="section"><h3>KEY POINTS</h3><ul>${e.keyPoints.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>
    ${e.timestamps?.length ? `<div class="section"><h3>TIMESTAMPS</h3>${e.timestamps.map(t =>
      `<div class="ts"><a href="#" data-t="${esc(t.time)}" data-v="${esc(e.videoId)}">${esc(t.time)}</a><span>${esc(t.label)}</span></div>`).join('')}</div>` : ''}
    ${e.hadTranscript ? '' : '<div class="note">No captions found: summarized from the description.</div>'}
    <div class="actions"><button class="tab" id="copyBtn">copy</button></div>`;
  card.querySelectorAll('.ts a').forEach(a => a.addEventListener('click', ev => {
    ev.preventDefault();
    chrome.tabs.create({ url: `https://www.youtube.com/watch?v=${a.dataset.v}&t=${toSec(a.dataset.t)}s` });
  }));
  $('copyBtn').onclick = () => {
    const txt = `${e.title}\n\nTL;DR: ${e.tldr}\n\n${e.keyPoints.map(p => `• ${p}`).join('\n')}`;
    navigator.clipboard.writeText(txt).then(() => {
      const b = $('copyBtn'); b.textContent = 'copied ✓'; b.classList.add('done');
      setTimeout(() => { b.textContent = 'copy'; b.classList.remove('done'); }, 1400);
    });
  };
}

function showError(msg) {
  const card = $('resultCard');
  card.classList.remove('hidden', 'show', 'error-shake');
  void card.offsetWidth;
  card.classList.add('error-shake');
  card.innerHTML = `<div class="error">⚠ ${esc(msg)}</div>`;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const videoId = tab && videoIdFrom(tab.url || '');
  if (!videoId) {
    $('videoTitle').textContent = 'No YouTube video in this tab';
    $('videoMeta').textContent = 'Open a youtube.com/watch page and try again.';
    return;
  }
  current = { tabId: tab.id, videoId };
  $('videoTitle').textContent = (tab.title || '').replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '') || videoId;
  $('videoMeta').textContent = '';
  $('summarizeBtn').disabled = false;

  // Show the latest saved summary for this video, if any.
  const { history = [] } = await chrome.storage.local.get('history');
  const prev = history.find(h => h.videoId === videoId);
  if (prev) {
    $('videoMeta').textContent = [prev.channel, fmtLen(prev.lengthSeconds)].filter(Boolean).join(' · ');
    $('btnText').textContent = 'SUMMARIZE AGAIN';
    renderResult(prev);
  }
}

$('summarizeBtn').onclick = async () => {
  if (!current) return;
  const btn = $('summarizeBtn');
  btn.disabled = true; btn.classList.add('loading'); $('btnText').textContent = 'SUMMARIZING…';
  $('resultCard').classList.add('hidden');
  document.body.classList.add('waiting');
  const res = await chrome.runtime.sendMessage({ type: 'SUMMARIZE', ...current });
  btn.disabled = false; btn.classList.remove('loading');
  document.body.classList.remove('waiting');
  if (res?.ok) {
    $('btnText').textContent = 'SUMMARIZE AGAIN';
    $('videoTitle').textContent = res.entry.title;
    $('videoMeta').textContent = [res.entry.channel, fmtLen(res.entry.lengthSeconds)].filter(Boolean).join(' · ');
    renderResult(res.entry);
  } else {
    $('btnText').textContent = 'SUMMARIZE';
    showError(res?.error || 'Something went wrong.');
  }
};

async function renderHistory() {
  const { history = [] } = await chrome.storage.local.get('history');
  const list = $('historyList');
  if (!history.length) { list.innerHTML = '<div class="empty">NO SUMMARIES YET</div>'; return; }
  list.innerHTML = history.map((h, i) => `
    <div class="glass hitem" data-i="${i}" style="--i:${Math.min(i, 12)}">
      <div class="hnum">SUMMARY ${String(history.length - i).padStart(3, '0')} · ${ago(h.createdAt)}</div>
      <div class="title">${esc(h.title)}</div>
      <div class="meta">${esc(h.channel)}</div>
    </div>`).join('');
  list.querySelectorAll('.hitem').forEach(el => el.onclick = () => {
    const h = history[el.dataset.i];
    showView('main');
    $('historyBackRow').classList.remove('hidden');
    $('videoTitle').textContent = h.title;
    $('videoMeta').textContent = [h.channel, fmtLen(h.lengthSeconds), ago(h.createdAt)].filter(Boolean).join(' · ');
    renderResult(h);
  });
}

function showView(v) {
  $('historyBackRow').classList.add('hidden');
  const el = $(v + 'View');
  ['main', 'history', 'settings'].forEach(n => $(n + 'View').classList.toggle('hidden', n !== v));
  el.classList.remove('view-in'); void el.offsetWidth; el.classList.add('view-in');
}

$('historyBtn').onclick = () => { showView('history'); renderHistory(); };
$('historyBackBtn').onclick = () => { showView('history'); renderHistory(); };
document.querySelectorAll('.back').forEach(b => b.onclick = () => { showView('main'); $('resultCard').classList.add('hidden'); init(); });
$('clearBtn').onclick = async () => {
  if (!confirm('Delete all saved summaries? This cannot be undone.')) return;
  await chrome.storage.local.set({ history: [] });
  renderHistory();
};
let settings = null;
const sel = $('provider');
sel.innerHTML = Object.entries(PROVIDERS).map(([id, p]) => `<option value="${id}">${esc(p.name)}</option>`).join('');

function fillProvider(id) {
  const def = PROVIDERS[id], saved = settings.providers[id] || {};
  $('apiKey').value = saved.apiKey || ''; $('apiKey').placeholder = def.keyHint;
  $('apiKey').disabled = !!def.noKey;
  $('apiKey').type = 'password'; $('toggleKey').textContent = 'show';
  $('model').value = saved.model || ''; $('model').placeholder = 'model name, e.g. gpt-4o-mini';
  $('baseUrlRow').classList.toggle('hidden', id !== 'custom');
  $('baseUrl').value = id === 'custom' ? saved.baseUrl || '' : ''; $('baseUrl').placeholder = def.baseUrl || 'https://your-server/v1';
  const host = (() => { try { return new URL(resolve(id, settings.providers).baseUrl).host; } catch { return 'your base URL'; } })();
  $('settingsNote').textContent = `Key stored only in this browser and sent only to ${host}.`
    + (id === 'ollama' ? ' Ollama needs OLLAMA_ORIGINS="chrome-extension://*".' : '');
}

$('settingsBtn').onclick = async () => {
  settings = await loadSettings();
  sel.value = settings.provider || 'anthropic'; fillProvider(sel.value);
  showView('settings');
};
sel.onchange = () => fillProvider(sel.value);
$('toggleKey').onclick = () => {
  const hidden = $('apiKey').type === 'password';
  $('apiKey').type = hidden ? 'text' : 'password';
  $('toggleKey').textContent = hidden ? 'hide' : 'show';
};
$('saveKey').onclick = async () => {
  const id = sel.value;
  const baseUrl = id === 'custom' ? $('baseUrl').value.trim() : '';
  const entry = { apiKey: $('apiKey').value.trim(), model: $('model').value.trim(), baseUrl };
  if (!entry.model) { $('settingsNote').textContent = '⚠ Enter a model name.'; return; }
  const effective = baseUrl || PROVIDERS[id].baseUrl;
  if (!effective) { $('settingsNote').textContent = '⚠ Enter a base URL for this provider.'; return; }
  let origin;
  try { origin = new URL(effective).origin + '/*'; } catch { $('settingsNote').textContent = '⚠ Base URL is not a valid URL.'; return; }
  // Custom hosts need runtime permission so the service worker can call them.
  if (!(await chrome.permissions.contains({ origins: [origin] })) && !(await chrome.permissions.request({ origins: [origin] }))) {
    $('settingsNote').textContent = `⚠ Permission to reach ${new URL(effective).host} was not granted.`; return;
  }
  settings.providers[id] = entry; settings.provider = id;
  await chrome.storage.local.set({ provider: id, providers: settings.providers });
  await chrome.storage.local.remove('apiKey');
  fillProvider(id);
  $('saveText').textContent = 'SAVED ✓';
  setTimeout(() => ($('saveText').textContent = 'SAVE'), 1400);
};
['apiKey', 'model', 'baseUrl'].forEach(f => $(f).addEventListener('keydown', e => { if (e.key === 'Enter') $('saveKey').click(); }));

init();
