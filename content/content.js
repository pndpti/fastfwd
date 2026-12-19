chrome.storage.sync.get('enabled', ({ enabled }) => {
  if (enabled) console.log('[Fastfwd] content script loaded');
});
