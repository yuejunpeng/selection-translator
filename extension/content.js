(() => {
  if (window.__LOCAL_CODEX_TRANSLATOR_LOADED__) return;
  window.__LOCAL_CODEX_TRANSLATOR_LOADED__ = true;

  const HOST_ID = 'local-codex-translator-host';
  const ICON_SIZE = 30;
  const POPUP_WIDTH = 368;
  const POPUP_MIN_WIDTH = 260;
  const POPUP_MIN_HEIGHT = 160;
  const VIEWPORT_MARGIN = 10;

  let settings = {
    enabled: true,
    model: 'gpt-6-luna',
    effort: 'none',
    targetLang: 'auto',
    popupWidth: null,
    popupHeight: null,
    settingsVersion: 2,
  };

  let hostEl = null;
  let shadow = null;
  let triggerBtn = null;
  let popupEl = null;
  let currentPort = null;
  let prefetchState = null; // { key, port, startedAt, model, effort, text, done, doneMsg, error, onEvent }

  let selectedText = '';
  let selectionRect = null;
  let isPinned = false;
  let activeLang = 'auto';
  let currentTranslation = '';
  let selectionTimer = null;
  let hasManualHeight = false;
  let isInteractingWithPopup = false;

  // Load initial settings & watch changes
  try {
    chrome.storage.local.get(settings, (res) => {
      if ((res.settingsVersion || 1) < 2) {
        res.effort = 'none';
        res.settingsVersion = 2;
        chrome.storage.local.set({ effort: 'none', settingsVersion: 2 });
      }
      settings = { ...settings, ...res };
      activeLang = settings.targetLang || 'auto';
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const [k, v] of Object.entries(changes)) {
        settings[k] = v.newValue;
      }
      if (changes.targetLang) {
        activeLang = changes.targetLang.newValue || 'auto';
      }
      if (changes.enabled && !changes.enabled.newValue) {
        hideTrigger();
      }
    });
  } catch {
    // ignore if extension context invalidated
  }

  function ensureUI() {
    if (hostEl && document.documentElement.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.style.cssText =
      'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;';
    shadow = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        --bg: #ffffff;
        --bg-soft: #f6f7f9;
        --bg-hover: #eceff4;
        --border: rgba(15, 23, 42, 0.12);
        --text: #0f172a;
        --text-muted: #64748b;
        --accent: #2563eb;
        --accent-hover: #1d4ed8;
        --accent-soft: rgba(37, 99, 235, 0.1);
        --danger: #dc2626;
        --shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(15, 23, 42, 0.08);
        --trigger-shadow: 0 4px 14px rgba(15, 23, 42, 0.18), 0 1px 3px rgba(15, 23, 42, 0.1);
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      }

      @media (prefers-color-scheme: dark) {
        :host {
          --bg: #181a20;
          --bg-soft: #22252e;
          --bg-hover: #2c303c;
          --border: rgba(255, 255, 255, 0.12);
          --text: #f1f5f9;
          --text-muted: #94a3b8;
          --accent: #60a5fa;
          --accent-hover: #3b82f6;
          --accent-soft: rgba(96, 165, 250, 0.15);
          --danger: #f87171;
          --shadow: 0 16px 38px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35);
          --trigger-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
        }
      }

      * {
        box-sizing: border-box;
      }

      .lct-trigger {
        position: fixed;
        width: ${ICON_SIZE}px;
        height: ${ICON_SIZE}px;
        border-radius: 9px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--accent);
        box-shadow: var(--trigger-shadow);
        display: none;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        pointer-events: auto;
        padding: 0;
        user-select: none;
        transition: transform 0.14s cubic-bezier(0.2, 0.8, 0.2, 1), background 0.14s ease, border-color 0.14s ease;
        animation: lct-pop 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
      }

      .lct-trigger:hover {
        transform: scale(1.08);
        background: var(--accent);
        color: #ffffff;
        border-color: var(--accent);
      }

      .lct-trigger:active {
        transform: scale(0.96);
      }

      .lct-trigger svg {
        width: 17px;
        height: 17px;
        display: block;
      }

      @keyframes lct-pop {
        from { opacity: 0; transform: scale(0.75) translateY(3px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }

      .lct-popup {
        position: fixed;
        width: ${POPUP_WIDTH}px;
        min-width: ${POPUP_MIN_WIDTH}px;
        min-height: ${POPUP_MIN_HEIGHT}px;
        max-width: calc(100vw - 20px);
        max-height: min(460px, calc(100vh - 24px));
        display: none;
        pointer-events: auto;
        font-size: 14px;
        line-height: 1.6;
        animation: lct-card-in 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
      }

      .lct-popup.lct-custom-height {
        max-height: calc(100vh - 20px);
      }

      .lct-popup.lct-resizing {
        animation: none;
        user-select: none;
      }

      .lct-card {
        width: 100%;
        height: 100%;
        max-height: inherit;
        background: var(--bg);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 13px;
        box-shadow: var(--shadow);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .lct-resize-handle {
        position: absolute;
        z-index: 10;
        user-select: none;
      }

      .lct-resize-n {
        top: -4px;
        left: 10px;
        right: 10px;
        height: 8px;
        cursor: ns-resize;
      }

      .lct-resize-s {
        bottom: -4px;
        left: 10px;
        right: 10px;
        height: 8px;
        cursor: ns-resize;
      }

      .lct-resize-w {
        left: -4px;
        top: 10px;
        bottom: 10px;
        width: 8px;
        cursor: ew-resize;
      }

      .lct-resize-e {
        right: -4px;
        top: 10px;
        bottom: 10px;
        width: 8px;
        cursor: ew-resize;
      }

      .lct-resize-nw {
        top: -4px;
        left: -4px;
        width: 14px;
        height: 14px;
        cursor: nwse-resize;
        z-index: 11;
      }

      .lct-resize-ne {
        top: -4px;
        right: -4px;
        width: 14px;
        height: 14px;
        cursor: nesw-resize;
        z-index: 11;
      }

      .lct-resize-sw {
        bottom: -4px;
        left: -4px;
        width: 14px;
        height: 14px;
        cursor: nesw-resize;
        z-index: 11;
      }

      .lct-resize-se {
        bottom: -4px;
        right: -4px;
        width: 14px;
        height: 14px;
        cursor: nwse-resize;
        z-index: 11;
      }

      .lct-resize-n::after,
      .lct-resize-s::after,
      .lct-resize-w::after,
      .lct-resize-e::after {
        content: '';
        position: absolute;
        background: var(--accent);
        opacity: 0;
        border-radius: 99px;
        transition: opacity 0.14s ease;
      }

      .lct-resize-n::after,
      .lct-resize-s::after {
        left: 20%;
        right: 20%;
        height: 2px;
        top: 3px;
      }

      .lct-resize-w::after,
      .lct-resize-e::after {
        top: 20%;
        bottom: 20%;
        width: 2px;
        left: 3px;
      }

      .lct-resize-n:hover::after,
      .lct-resize-s:hover::after,
      .lct-resize-w:hover::after,
      .lct-resize-e:hover::after {
        opacity: 0.55;
      }

      @keyframes lct-card-in {
        from { opacity: 0; transform: translateY(5px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }

      .lct-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 11px 9px 13px;
        background: var(--bg-soft);
        border-bottom: 1px solid var(--border);
        cursor: grab;
        user-select: none;
      }

      .lct-header:active {
        cursor: grabbing;
      }

      .lct-title-wrap {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }

      .lct-logo {
        width: 18px;
        height: 18px;
        border-radius: 5px;
        background: var(--accent);
        color: #ffffff;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .lct-logo svg {
        width: 12px;
        height: 12px;
      }

      .lct-title {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--text);
        white-space: nowrap;
      }

      .lct-badge {
        font-size: 10.5px;
        font-weight: 500;
        color: var(--text-muted);
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 99px;
        padding: 1px 6px;
        white-space: nowrap;
      }

      .lct-controls {
        display: flex;
        align-items: center;
        gap: 3px;
        flex-shrink: 0;
      }

      .lct-lang-select {
        appearance: none;
        background: var(--bg);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 2px 7px;
        font-size: 11.5px;
        cursor: pointer;
        outline: none;
        margin-right: 3px;
      }

      .lct-lang-select:hover {
        border-color: var(--accent);
      }

      .lct-icon-btn {
        width: 24px;
        height: 24px;
        border: none;
        background: transparent;
        color: var(--text-muted);
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
        transition: background 0.12s, color 0.12s;
      }

      .lct-icon-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .lct-icon-btn.active {
        background: var(--accent-soft);
        color: var(--accent);
      }

      .lct-icon-btn svg {
        width: 14px;
        height: 14px;
      }

      .lct-source {
        padding: 8px 13px;
        font-size: 12px;
        line-height: 1.45;
        color: var(--text-muted);
        border-bottom: 1px dashed var(--border);
        background: transparent;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
      }

      .lct-body {
        padding: 12px 14px;
        overflow-y: auto;
        flex: 1;
        min-height: 44px;
        white-space: pre-wrap;
        word-break: break-word;
        user-select: text;
        color: var(--text);
        font-size: 14.5px;
        line-height: 1.65;
      }

      .lct-body.error {
        color: var(--danger);
        font-size: 13px;
      }

      .lct-loading {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        color: var(--text-muted);
        font-size: 13px;
      }

      .lct-spinner {
        width: 14px;
        height: 14px;
        border: 2px solid var(--border);
        border-top-color: var(--accent);
        border-radius: 50%;
        animation: lct-spin 0.7s linear infinite;
      }

      @keyframes lct-spin {
        to { transform: rotate(360deg); }
      }

      .lct-cursor {
        display: inline-block;
        width: 2px;
        height: 14px;
        background: var(--accent);
        margin-left: 2px;
        vertical-align: -2px;
        animation: lct-blink 0.9s steps(2, start) infinite;
      }

      @keyframes lct-blink {
        to { visibility: hidden; }
      }

      .lct-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 7px 12px;
        border-top: 1px solid var(--border);
        background: var(--bg-soft);
        font-size: 11.5px;
        color: var(--text-muted);
      }

      .lct-copy-btn {
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        border-radius: 6px;
        padding: 3px 9px;
        font-size: 11.5px;
        cursor: pointer;
        transition: background 0.12s, border-color 0.12s, color 0.12s;
      }

      .lct-copy-btn:hover {
        border-color: var(--accent);
        color: var(--accent);
      }

      .lct-copy-btn:disabled {
        opacity: 0.45;
        cursor: default;
      }
    `;
    shadow.appendChild(style);

    // Floating top-right trigger button
    triggerBtn = document.createElement('button');
    triggerBtn.className = 'lct-trigger';
    triggerBtn.type = 'button';
    triggerBtn.title = '点击翻译 (Local Codex)';
    triggerBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M5 8l6 6"/>
        <path d="M4 14l6-6 2-3"/>
        <path d="M2 5h12"/>
        <path d="M7 2h1"/>
        <path d="M22 22l-5-10-5 10"/>
        <path d="M14 18h6"/>
      </svg>
    `;
    triggerBtn.addEventListener('mouseenter', () => {
      startPrefetch();
    });
    triggerBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    triggerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPopupAndTranslate(false);
    });
    shadow.appendChild(triggerBtn);

    // Floating translation popup box
    popupEl = document.createElement('div');
    popupEl.className = 'lct-popup';
    popupEl.innerHTML = `
      <div class="lct-resize-handle lct-resize-n" data-resize="n"></div>
      <div class="lct-resize-handle lct-resize-s" data-resize="s"></div>
      <div class="lct-resize-handle lct-resize-w" data-resize="w"></div>
      <div class="lct-resize-handle lct-resize-e" data-resize="e"></div>
      <div class="lct-resize-handle lct-resize-nw" data-resize="nw"></div>
      <div class="lct-resize-handle lct-resize-ne" data-resize="ne"></div>
      <div class="lct-resize-handle lct-resize-sw" data-resize="sw"></div>
      <div class="lct-resize-handle lct-resize-se" data-resize="se"></div>
      <div class="lct-card">
        <div class="lct-header" data-role="drag-handle" title="拖动移动位置，双击重置大小">
          <div class="lct-title-wrap">
            <span class="lct-logo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M5 8l6 6"/><path d="M4 14l6-6 2-3"/><path d="M2 5h12"/><path d="M22 22l-5-10-5 10"/><path d="M14 18h6"/>
              </svg>
            </span>
            <span class="lct-title">翻译</span>
            <span class="lct-badge" data-role="model-badge">gpt-6-luna · low</span>
          </div>
          <div class="lct-controls">
            <select class="lct-lang-select" data-role="lang-select" title="目标语言">
              <option value="auto">自动</option>
              <option value="zh">译为中文</option>
              <option value="en">译为英文</option>
            </select>
            <button class="lct-icon-btn" data-role="retry" title="重新翻译" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
              </svg>
            </button>
            <button class="lct-icon-btn" data-role="pin" title="固定窗口" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>
              </svg>
            </button>
            <button class="lct-icon-btn" data-role="close" title="关闭 (Esc)" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        </div>
        <div class="lct-source" data-role="source"></div>
        <div class="lct-body" data-role="body"></div>
        <div class="lct-footer">
          <span data-role="status">准备就绪</span>
          <button class="lct-copy-btn" data-role="copy" type="button" disabled>复制译文</button>
        </div>
      </div>
    `;
    shadow.appendChild(popupEl);

    // Wire popup buttons
    const langSelect = popupEl.querySelector('[data-role="lang-select"]');
    const retryBtn = popupEl.querySelector('[data-role="retry"]');
    const pinBtn = popupEl.querySelector('[data-role="pin"]');
    const closeBtn = popupEl.querySelector('[data-role="close"]');
    const copyBtn = popupEl.querySelector('[data-role="copy"]');
    const dragHandle = popupEl.querySelector('[data-role="drag-handle"]');

    langSelect.addEventListener('change', () => {
      activeLang = langSelect.value;
      startTranslation(false);
    });

    retryBtn.addEventListener('click', () => startTranslation(true));

    pinBtn.addEventListener('click', () => {
      isPinned = !isPinned;
      pinBtn.classList.toggle('active', isPinned);
    });

    closeBtn.addEventListener('click', () => hidePopup(true));

    copyBtn.addEventListener('click', async () => {
      if (!currentTranslation) return;
      try {
        await navigator.clipboard.writeText(currentTranslation);
        copyBtn.textContent = '✓ 已复制';
        setTimeout(() => {
          copyBtn.textContent = '复制译文';
        }, 1400);
      } catch {
        // fallback copy
        const ta = document.createElement('textarea');
        ta.value = currentTranslation;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        copyBtn.textContent = '✓ 已复制';
        setTimeout(() => {
          copyBtn.textContent = '复制译文';
        }, 1400);
      }
    });

    // Make popup draggable by header (double-click header resets size)
    let dragState = null;
    let resizeState = null;

    dragHandle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button, select')) return;
      const rect = popupEl.getBoundingClientRect();
      isInteractingWithPopup = true;
      dragState = {
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
      };
      e.preventDefault();
    });

    dragHandle.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, select')) return;
      settings.popupWidth = null;
      settings.popupHeight = null;
      hasManualHeight = false;
      popupEl.style.width = `${POPUP_WIDTH}px`;
      popupEl.style.height = '';
      popupEl.classList.remove('lct-custom-height');
      try {
        chrome.storage.local.set({ popupWidth: null, popupHeight: null });
      } catch {}
    });

    // Edge & corner resize handles (left/right/top/bottom + 4 corners)
    popupEl.querySelectorAll('[data-resize]').forEach((handle) => {
      handle.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const dir = handle.getAttribute('data-resize') || '';
        const rect = popupEl.getBoundingClientRect();
        isInteractingWithPopup = true;
        resizeState = {
          dir,
          startX: e.clientX,
          startY: e.clientY,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
        popupEl.classList.add('lct-resizing');
        e.preventDefault();
        e.stopPropagation();
      });
    });

    window.addEventListener('mousemove', (e) => {
      if (resizeState) {
        const { dir, startX, startY, left, top, right, bottom, width, height } = resizeState;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (dir.includes('e')) {
          const maxW = window.innerWidth - left - VIEWPORT_MARGIN;
          const newW = clamp(width + dx, POPUP_MIN_WIDTH, maxW);
          popupEl.style.width = `${Math.round(newW)}px`;
        } else if (dir.includes('w')) {
          const maxW = right - VIEWPORT_MARGIN;
          const newW = clamp(width - dx, POPUP_MIN_WIDTH, maxW);
          popupEl.style.width = `${Math.round(newW)}px`;
          popupEl.style.left = `${Math.round(right - newW)}px`;
        }

        if (dir.includes('s')) {
          const maxH = window.innerHeight - top - VIEWPORT_MARGIN;
          const newH = clamp(height + dy, POPUP_MIN_HEIGHT, maxH);
          popupEl.classList.add('lct-custom-height');
          popupEl.style.height = `${Math.round(newH)}px`;
          hasManualHeight = true;
        } else if (dir.includes('n')) {
          const maxH = bottom - VIEWPORT_MARGIN;
          const newH = clamp(height - dy, POPUP_MIN_HEIGHT, maxH);
          popupEl.classList.add('lct-custom-height');
          popupEl.style.height = `${Math.round(newH)}px`;
          popupEl.style.top = `${Math.round(bottom - newH)}px`;
          hasManualHeight = true;
        }
        return;
      }

      if (!dragState) return;
      const rect = popupEl.getBoundingClientRect();
      const nextLeft = clamp(e.clientX - dragState.offsetX, VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
      const nextTop = clamp(e.clientY - dragState.offsetY, VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
      popupEl.style.left = `${Math.round(nextLeft)}px`;
      popupEl.style.top = `${Math.round(nextTop)}px`;
    });

    window.addEventListener('mouseup', () => {
      if (resizeState) {
        const rect = popupEl.getBoundingClientRect();
        const dir = resizeState.dir;
        popupEl.classList.remove('lct-resizing');
        resizeState = null;

        const saved = {};
        if (dir.includes('e') || dir.includes('w')) {
          settings.popupWidth = Math.round(rect.width);
          saved.popupWidth = settings.popupWidth;
        }
        if (dir.includes('n') || dir.includes('s')) {
          settings.popupHeight = Math.round(rect.height);
          saved.popupHeight = settings.popupHeight;
        }
        if (Object.keys(saved).length > 0) {
          try {
            chrome.storage.local.set(saved);
          } catch {}
        }
      }
      if (dragState || isInteractingWithPopup) {
        dragState = null;
        setTimeout(() => {
          isInteractingWithPopup = false;
        }, 0);
      }
    });

    document.documentElement.appendChild(hostEl);
  }

  function clamp(val, min, max) {
    if (max < min) return min;
    return Math.min(Math.max(val, min), max);
  }

  function isEventInsideUI(e) {
    if (!hostEl) return false;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    return path.includes(hostEl);
  }

  function getSelectionInfo() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    // Ignore selections made inside our own popup
    if (hostEl && (hostEl.contains(sel.anchorNode) || hostEl.contains(sel.focusNode))) {
      return null;
    }

    const text = sel.toString().trim();
    if (!text) return null;

    const range = sel.getRangeAt(0);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
    const bounding = range.getBoundingClientRect();
    if ((!bounding || (bounding.width === 0 && bounding.height === 0)) && rects.length === 0) {
      return null;
    }

    // Compute exact top-right corner of the selection (topmost line's right edge)
    let topRightX = bounding.right;
    let topRightY = bounding.top;
    if (rects.length > 0) {
      const minTop = Math.min(...rects.map((r) => r.top));
      const topLineRects = rects.filter((r) => Math.abs(r.top - minTop) <= 8);
      topRightX = Math.max(...topLineRects.map((r) => r.right));
      topRightY = minTop;
    }

    return {
      text,
      bounding,
      topRightX,
      topRightY,
    };
  }

  function showTrigger(info) {
    ensureUI();
    selectedText = info.text;
    selectionRect = info;

    // Position the small icon at the top-right corner of the selection
    const left = clamp(
      info.topRightX + 4,
      VIEWPORT_MARGIN,
      window.innerWidth - ICON_SIZE - VIEWPORT_MARGIN
    );
    const preferredTop = info.topRightY - ICON_SIZE - 4;
    const top =
      preferredTop >= VIEWPORT_MARGIN
        ? preferredTop
        : clamp(info.topRightY + 4, VIEWPORT_MARGIN, window.innerHeight - ICON_SIZE - VIEWPORT_MARGIN);

    triggerBtn.style.left = `${Math.round(left)}px`;
    triggerBtn.style.top = `${Math.round(top)}px`;
    triggerBtn.style.display = 'flex';
  }

  function cancelPrefetch() {
    if (!prefetchState) return;
    const p = prefetchState;
    prefetchState = null;
    if (!p.claimed && p.port) {
      try {
        p.port.postMessage({ type: 'cancel' });
        p.port.disconnect();
      } catch {}
    }
  }

  function makePrefetchKey(text, targetLang, model, effort) {
    return `${model}|${effort}|${targetLang}|${text}`;
  }

  function startPrefetch() {
    if (!selectedText) return;
    const key = makePrefetchKey(selectedText, activeLang, settings.model, settings.effort);
    if (prefetchState && prefetchState.key === key) return;
    cancelPrefetch();

    let port;
    try {
      port = chrome.runtime.connect({ name: 'codex-translate' });
    } catch {
      return;
    }

    const state = {
      key,
      port,
      startedAt: Date.now(),
      model: settings.model,
      effort: settings.effort,
      text: '',
      done: false,
      doneMsg: null,
      error: null,
      claimed: false,
      onEvent: null,
    };
    prefetchState = state;

    port.onMessage.addListener((msg) => {
      if (msg.type === 'start') {
        if (msg.model) state.model = msg.model;
        if (msg.effort) state.effort = msg.effort;
      } else if (msg.type === 'delta') {
        state.text += msg.delta || '';
      } else if (msg.type === 'done') {
        state.done = true;
        state.doneMsg = msg;
        if (typeof msg.text === 'string' && msg.text.trim()) {
          state.text = msg.text.trim();
        }
      } else if (msg.type === 'error') {
        state.done = true;
        state.error = msg.error || '翻译失败';
      }
      if (state.onEvent) {
        state.onEvent(msg);
      }
    });

    port.postMessage({
      type: 'translate',
      text: selectedText,
      targetLang: activeLang,
      model: settings.model,
      effort: settings.effort,
      noCache: false,
    });
  }

  function hideTrigger(keepPrefetch = false) {
    if (triggerBtn) {
      triggerBtn.style.display = 'none';
    }
    if (!keepPrefetch) {
      cancelPrefetch();
    }
  }

  function disconnectPort() {
    if (currentPort) {
      try {
        currentPort.postMessage({ type: 'cancel' });
        currentPort.disconnect();
      } catch {}
      currentPort = null;
    }
  }

  function hidePopup(force = false) {
    if (!popupEl) return;
    if (isPinned && !force) return;
    popupEl.style.display = 'none';
    disconnectPort();
    if (force) {
      isPinned = false;
      const pinBtn = popupEl.querySelector('[data-role="pin"]');
      if (pinBtn) pinBtn.classList.remove('active');
    }
  }

  function positionPopupNearSelection() {
    if (!selectionRect || !popupEl) return;
    const b = selectionRect.bounding;
    const maxW = window.innerWidth - VIEWPORT_MARGIN * 2;
    const maxH = window.innerHeight - VIEWPORT_MARGIN * 2;
    const desiredW = settings.popupWidth || POPUP_WIDTH;
    const width = clamp(desiredW, POPUP_MIN_WIDTH, maxW);

    popupEl.style.width = `${Math.round(width)}px`;

    let estHeight = 220;
    if (settings.popupHeight) {
      const height = clamp(settings.popupHeight, POPUP_MIN_HEIGHT, maxH);
      popupEl.classList.add('lct-custom-height');
      popupEl.style.height = `${Math.round(height)}px`;
      hasManualHeight = true;
      estHeight = height;
    } else {
      popupEl.classList.remove('lct-custom-height');
      popupEl.style.height = '';
      hasManualHeight = false;
    }

    let left = clamp(b.left, VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    let top = b.bottom + 10;
    if (top + estHeight > window.innerHeight - VIEWPORT_MARGIN && b.top - estHeight - 10 >= VIEWPORT_MARGIN) {
      top = b.top - estHeight - 10;
    } else {
      top = clamp(top, VIEWPORT_MARGIN, window.innerHeight - Math.min(estHeight, 160) - VIEWPORT_MARGIN);
    }

    popupEl.style.left = `${Math.round(left)}px`;
    popupEl.style.top = `${Math.round(top)}px`;
  }

  function openPopupAndTranslate(noCache = false) {
    if (!selectedText) return;
    ensureUI();
    hideTrigger(true);

    const sourceEl = popupEl.querySelector('[data-role="source"]');
    const langSelect = popupEl.querySelector('[data-role="lang-select"]');
    const badgeEl = popupEl.querySelector('[data-role="model-badge"]');

    sourceEl.textContent = selectedText;
    langSelect.value = activeLang;
    badgeEl.textContent = `${settings.model} · ${settings.effort}`;

    popupEl.style.display = 'flex';
    positionPopupNearSelection();

    startTranslation(noCache);
  }

  function startTranslation(noCache = false) {
    if (!selectedText || !popupEl) return;
    disconnectPort();

    const bodyEl = popupEl.querySelector('[data-role="body"]');
    const statusEl = popupEl.querySelector('[data-role="status"]');
    const copyBtn = popupEl.querySelector('[data-role="copy"]');
    const badgeEl = popupEl.querySelector('[data-role="model-badge"]');

    currentTranslation = '';
    copyBtn.disabled = true;
    copyBtn.textContent = '复制译文';
    bodyEl.classList.remove('error');
    bodyEl.innerHTML = `<span class="lct-loading"><span class="lct-spinner"></span>正在用本地 Codex 翻译...</span>`;
    statusEl.textContent = '翻译中...';
    badgeEl.textContent = `${settings.model} · ${settings.effort}`;

    let startedAt = Date.now();
    let hasReceivedDelta = false;

    const textNode = document.createTextNode('');
    const cursorEl = document.createElement('span');
    cursorEl.className = 'lct-cursor';

    const handleMsg = (msg, portRef) => {
      if (portRef && portRef !== currentPort) return;

      if (msg.type === 'start') {
        statusEl.textContent = '翻译中...';
        if (msg.model && msg.effort) {
          badgeEl.textContent = `${msg.model} · ${msg.effort}`;
        }
      } else if (msg.type === 'delta') {
        if (!hasReceivedDelta) {
          hasReceivedDelta = true;
          bodyEl.textContent = '';
          bodyEl.appendChild(textNode);
          bodyEl.appendChild(cursorEl);
        }
        currentTranslation += msg.delta || '';
        textNode.textContent = currentTranslation;
        copyBtn.disabled = !currentTranslation.trim();
        if (!hasManualHeight) {
          const rect = popupEl.getBoundingClientRect();
          if (rect.bottom > window.innerHeight - VIEWPORT_MARGIN) {
            const newTop = clamp(
              window.innerHeight - rect.height - VIEWPORT_MARGIN,
              VIEWPORT_MARGIN,
              window.innerHeight - VIEWPORT_MARGIN
            );
            popupEl.style.top = `${Math.round(newTop)}px`;
          }
        }
      } else if (msg.type === 'done') {
        cursorEl.remove();
        if (typeof msg.text === 'string' && msg.text.trim()) {
          currentTranslation = msg.text.trim();
          bodyEl.textContent = currentTranslation;
        }
        copyBtn.disabled = !currentTranslation.trim();
        const sec = ((msg.durationMs ?? Date.now() - startedAt) / 1000).toFixed(1);
        statusEl.textContent = msg.cached ? `缓存命中 · ${msg.durationMs ?? 0}ms` : `完成 · ${sec}s`;
        disconnectPort();
      } else if (msg.type === 'error') {
        cursorEl.remove();
        bodyEl.classList.add('error');
        bodyEl.textContent = msg.error || '翻译失败';
        statusEl.textContent = '出错';
        disconnectPort();
      }
    };

    // Seamlessly attach to hover-prefetched stream if available!
    const expectedKey = makePrefetchKey(selectedText, activeLang, settings.model, settings.effort);
    if (!noCache && prefetchState && prefetchState.key === expectedKey) {
      const pf = prefetchState;
      prefetchState = null;
      pf.claimed = true;
      currentPort = pf.port;
      startedAt = pf.startedAt;
      badgeEl.textContent = `${pf.model} · ${pf.effort}`;

      if (pf.text) {
        handleMsg({ type: 'delta', delta: pf.text }, pf.port);
      }
      if (pf.done) {
        if (pf.error) {
          handleMsg({ type: 'error', error: pf.error }, pf.port);
        } else if (pf.doneMsg) {
          handleMsg(pf.doneMsg, pf.port);
        }
        return;
      }
      pf.onEvent = (msg) => handleMsg(msg, pf.port);
      return;
    }
    cancelPrefetch();

    try {
      currentPort = chrome.runtime.connect({ name: 'codex-translate' });
    } catch {
      bodyEl.classList.add('error');
      bodyEl.textContent = '扩展上下文已刷新，请重新加载当前网页后再试。';
      statusEl.textContent = '需要刷新页面';
      return;
    }

    const port = currentPort;
    port.onMessage.addListener((msg) => handleMsg(msg, port));
    port.postMessage({
      type: 'translate',
      text: selectedText,
      targetLang: activeLang,
      model: settings.model,
      effort: settings.effort,
      noCache,
    });
  }

  function handleSelectionCheck() {
    if (!settings.enabled) {
      hideTrigger();
      return;
    }
    const info = getSelectionInfo();
    if (!info) {
      hideTrigger();
      return;
    }
    showTrigger(info);
  }

  document.addEventListener('mouseup', (e) => {
    if (isInteractingWithPopup || isEventInsideUI(e)) return;
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(handleSelectionCheck, 35);
  });

  document.addEventListener('keyup', (e) => {
    if (e.key === 'Escape') {
      hideTrigger();
      hidePopup(true);
      return;
    }
    if (e.shiftKey || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(handleSelectionCheck, 60);
    }
  });

  document.addEventListener('mousedown', (e) => {
    if (isEventInsideUI(e)) return;
    hideTrigger();
    hidePopup(false);
  });

  window.addEventListener(
    'scroll',
    () => {
      hideTrigger();
    },
    { passive: true, capture: true }
  );
})();
