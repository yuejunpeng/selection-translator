const DEFAULT_SETTINGS = {
  enabled: true,
  serverUrl: 'http://127.0.0.1:18765',
  model: 'gpt-6-luna',
  effort: 'none',
  targetLang: 'auto',
  settingsVersion: 2,
};

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  if ((stored.settingsVersion || 1) < 2) {
    const migrated = { ...DEFAULT_SETTINGS, ...stored, effort: 'none', settingsVersion: 2 };
    await chrome.storage.local.set({ effort: 'none', settingsVersion: 2 });
    return migrated;
  }
  return { ...DEFAULT_SETTINGS, ...stored };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'get-settings') {
    getSettings().then(sendResponse);
    return true;
  }
  if (msg?.type === 'health') {
    (async () => {
      const settings = await getSettings();
      const base = (msg.serverUrl || settings.serverUrl).replace(/\/+$/, '');
      try {
        const res = await fetch(`${base}/api/health`, { method: 'GET' });
        const data = await res.json();
        sendResponse({ ok: res.ok && data.ok, data });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || '无法连接本地翻译服务' });
      }
    })();
    return true;
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'codex-translate') return;

  let controller = null;
  let disconnected = false;

  const safePost = (payload) => {
    if (!disconnected) {
      try {
        port.postMessage(payload);
      } catch {
        disconnected = true;
      }
    }
  };

  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (controller) {
      controller.abort();
      controller = null;
    }
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === 'cancel') {
      if (controller) {
        controller.abort();
        controller = null;
      }
      return;
    }

    if (msg?.type !== 'translate') return;

    if (controller) {
      controller.abort();
    }
    controller = new AbortController();
    const signal = controller.signal;

    const settings = await getSettings();
    const base = settings.serverUrl.replace(/\/+$/, '');
    const model = msg.model || settings.model;
    const effort = msg.effort || settings.effort;
    const targetLang = msg.targetLang || settings.targetLang;

    try {
      const res = await fetch(`${base}/api/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: msg.text,
          targetLang,
          model,
          effort,
          stream: true,
          noCache: Boolean(msg.noCache),
        }),
        signal,
      });

      if (!res.ok) {
        let errText = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j?.error) errText = j.error;
        } catch {}
        safePost({ type: 'error', error: errText });
        return;
      }

      if (!res.body) {
        safePost({ type: 'error', error: '本地服务未返回流式响应' });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sepIndex;
        while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
          const rawEvent = buffer.slice(0, sepIndex).trim();
          buffer = buffer.slice(sepIndex + 2);
          for (const line of rawEvent.split('\n')) {
            if (line.startsWith('data:')) {
              const jsonStr = line.slice(5).trim();
              if (!jsonStr) continue;
              try {
                const evt = JSON.parse(jsonStr);
                safePost(evt);
              } catch {}
            }
          }
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError' || disconnected) return;
      const isNetworkErr =
        /Failed to fetch|NetworkError|ERR_CONNECTION_REFUSED/i.test(err?.message || '');
      safePost({
        type: 'error',
        error: isNetworkErr
          ? '无法连接本地翻译服务 (127.0.0.1:18765)，请确认后台服务已启动。'
          : err?.message || '翻译请求失败',
      });
    }
  });
});
