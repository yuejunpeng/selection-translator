const DEFAULT_SETTINGS = {
  enabled: true,
  serverUrl: 'http://127.0.0.1:18765',
  model: 'gpt-6-luna',
  effort: 'none',
  targetLang: 'auto',
};

const els = {
  dot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  refreshBtn: document.getElementById('refresh-btn'),
  enabled: document.getElementById('enabled'),
  model: document.getElementById('model'),
  effort: document.getElementById('effort'),
  targetLang: document.getElementById('targetLang'),
  serverUrl: document.getElementById('serverUrl'),
};

function checkHealth(serverUrl) {
  els.dot.className = 'dot';
  els.statusText.textContent = '检查本地服务中...';
  chrome.runtime.sendMessage({ type: 'health', serverUrl }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      els.dot.className = 'dot err';
      els.statusText.textContent = '本地服务未启动';
      return;
    }
    els.dot.className = 'dot ok';
    const ver = res.data?.codexVersion ? ` (${res.data.codexVersion})` : '';
    els.statusText.textContent = `已连接${ver}`;
  });
}

chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
  const cfg = { ...DEFAULT_SETTINGS, ...stored };
  els.enabled.checked = Boolean(cfg.enabled);
  els.model.value = cfg.model;
  els.effort.value = cfg.effort;
  els.targetLang.value = cfg.targetLang;
  els.serverUrl.value = cfg.serverUrl;
  checkHealth(cfg.serverUrl);
});

function save() {
  const next = {
    enabled: els.enabled.checked,
    model: els.model.value,
    effort: els.effort.value,
    targetLang: els.targetLang.value,
    serverUrl: els.serverUrl.value.trim() || DEFAULT_SETTINGS.serverUrl,
  };
  chrome.storage.local.set(next);
}

els.enabled.addEventListener('change', save);
els.model.addEventListener('change', save);
els.effort.addEventListener('change', save);
els.targetLang.addEventListener('change', save);
els.serverUrl.addEventListener('change', () => {
  save();
  checkHealth(els.serverUrl.value.trim());
});
els.refreshBtn.addEventListener('click', () => checkHealth(els.serverUrl.value.trim()));
