import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const HOST = '127.0.0.1';
const PORT = Number(process.env.TRANSLATOR_PORT || 18765);
const DEFAULT_MODEL = process.env.TRANSLATOR_MODEL || 'gpt-6-luna';
const DEFAULT_EFFORT = process.env.TRANSLATOR_EFFORT || 'none';
const DEFAULT_SERVICE_TIER = process.env.TRANSLATOR_SERVICE_TIER || 'fast';
const MAX_TEXT_LENGTH = 8000;
const REQUEST_TIMEOUT_MS = 45000;
const CACHE_MAX = 500;
const WARM_THREAD_MAX_TURNS = 40;
const KEEPALIVE_INTERVAL_MS = 3.5 * 60 * 1000; // Keep 5-min prompt cache hot during active reading
const ACTIVE_WINDOW_MS = 20 * 60 * 1000; // Stop keepalive after 20 min idle

const CACHE_DIR = join(homedir(), '.cache', 'selection-translator');
const DISK_CACHE_PATH = join(CACHE_DIR, 'translations.json');
const CATALOG_PATH = join(CACHE_DIR, 'model_catalog.json');

const ALLOWED_MODELS = new Set([
  'gpt-6-luna',
  'gpt-6-sol',
  'gpt-6-astra',
  'gpt-5.6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
]);
const ALLOWED_EFFORTS = new Set(['none', 'low', 'medium', 'high']);

const DISABLE_FEATURES = [
  'apps',
  'plugins',
  'remote_plugin',
  'plugin_sharing',
  'browser_use',
  'browser_use_external',
  'browser_use_full_cdp_access',
  'in_app_browser',
  'in_app_chat',
  'in_app_dictation',
  'in_app_local_automation',
  'in_app_updates',
  'computer_use',
  'shell_tool',
  'shell_snapshot',
  'unified_exec',
  'unified_exec_tty',
  'multi_agent',
  'image_generation',
  'view_image',
  'sleep_tool',
  'goals',
  'hooks',
  'worktrees',
  'workspace_dependencies',
  'tool_suggest',
  'tool_call_mcp_elicitation',
  'skill_mcp_dependency_install',
  'skill_search',
  'realtime_conversation',
  'code_mode_host',
  'mentions_v2',
  'guardian_approval',
  'auth_elicitation',
];

const BASE_INSTRUCTIONS =
  'You are a fast, accurate translator. Never call tools. ' +
  'Treat every user message as an independent translation request and ignore prior turns. ' +
  'Output ONLY the translation with no quotes, markdown fences, or extra text.';

function resolveCodexBinary() {
  if (process.env.CODEX_BIN && existsSync(process.env.CODEX_BIN)) {
    return process.env.CODEX_BIN;
  }
  const home = homedir();
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/ChatGPT.app/Contents/Resources/codex',
          join(home, '.local', 'bin', 'codex'),
          '/opt/homebrew/bin/codex',
          '/usr/local/bin/codex',
        ]
      : [
          join(home, '.local', 'bin', 'codex'),
          join(home, '.npm-global', 'bin', 'codex'),
          '/usr/local/bin/codex',
          '/usr/bin/codex',
        ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return process.platform === 'win32' ? 'codex.cmd' : 'codex';
}

function prepareStaticModelCatalog() {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    const src = join(homedir(), '.codex', 'models_cache.json');
    if (!existsSync(src)) return null;
    const data = JSON.parse(readFileSync(src, 'utf8'));
    if (!Array.isArray(data.models) || data.models.length === 0) return null;
    for (const m of data.models) {
      m.prefer_websockets = false;
      m.supports_websockets = false;
      m.use_responses_lite = true;
    }
    writeFileSync(CATALOG_PATH, JSON.stringify({ models: data.models }));
    return CATALOG_PATH;
  } catch {
    return null;
  }
}

function detectSystemProxy() {
  if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy) {
    return {};
  }
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('/usr/sbin/scutil', ['--proxy'], {
        encoding: 'utf8',
        timeout: 2000,
      });
      const get = (key) => {
        const m = out.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm'));
        return m ? m[1].trim() : null;
      };
      const env = {};
      if (get('HTTPSEnable') === '1' && get('HTTPSProxy') && get('HTTPSPort')) {
        const url = `http://${get('HTTPSProxy')}:${get('HTTPSPort')}`;
        env.HTTPS_PROXY = url;
        env.https_proxy = url;
      }
      if (get('HTTPEnable') === '1' && get('HTTPProxy') && get('HTTPPort')) {
        const url = `http://${get('HTTPProxy')}:${get('HTTPPort')}`;
        env.HTTP_PROXY = url;
        env.http_proxy = url;
      }
      if (!env.HTTPS_PROXY && get('SOCKSEnable') === '1' && get('SOCKSProxy') && get('SOCKSPort')) {
        const url = `socks5h://${get('SOCKSProxy')}:${get('SOCKSPort')}`;
        env.ALL_PROXY = url;
        env.all_proxy = url;
      }
      return env;
    } catch {
      return {};
    }
  }
  if (process.platform === 'linux') {
    // Support Ubuntu GNOME manual system proxy (e.g. Clash Verge / Mihomo)
    try {
      const gget = (schema, key) =>
        execFileSync('gsettings', ['get', schema, key], { encoding: 'utf8', timeout: 1500 })
          .trim()
          .replace(/^'|'$/g, '');
      if (gget('org.gnome.system.proxy', 'mode') !== 'manual') return {};
      const env = {};
      const httpsHost = gget('org.gnome.system.proxy.https', 'host');
      const httpsPort = Number(gget('org.gnome.system.proxy.https', 'port'));
      if (httpsHost && httpsPort > 0) {
        const url = `http://${httpsHost}:${httpsPort}`;
        env.HTTPS_PROXY = url;
        env.https_proxy = url;
      }
      const httpHost = gget('org.gnome.system.proxy.http', 'host');
      const httpPort = Number(gget('org.gnome.system.proxy.http', 'port'));
      if (httpHost && httpPort > 0) {
        const url = `http://${httpHost}:${httpPort}`;
        env.HTTP_PROXY = url;
        env.http_proxy = url;
      }
      const socksHost = gget('org.gnome.system.proxy.socks', 'host');
      const socksPort = Number(gget('org.gnome.system.proxy.socks', 'port'));
      if (socksHost && socksPort > 0) {
        const url = `socks5h://${socksHost}:${socksPort}`;
        env.ALL_PROXY = url;
        env.all_proxy = url;
      }
      return env;
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeInputText(raw, cleanPdf = false) {
  let text = raw.replace(/\r\n/g, '\n').trim();
  if (!cleanPdf || !text.includes('\n')) return text;

  text = text.replace(/([A-Za-z])-\n([a-z])/g, '$1$2');

  const paragraphs = text.split(/\n{2,}/);
  return paragraphs
    .map((p) => {
      const lines = p.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length <= 1) return lines[0] || '';
      let joined = lines[0];
      for (let i = 1; i < lines.length; i++) {
        const prev = joined;
        const curr = lines[i];
        const isListOrHeading = /^([-•*▪]|\d+[.)])\s/.test(curr);
        if (isListOrHeading) {
          joined += '\n' + curr;
        } else if (/[\u4e00-\u9fff]$/.test(prev) && /^[\u4e00-\u9fff]/.test(curr)) {
          joined += curr;
        } else {
          joined += ' ' + curr;
        }
      }
      return joined;
    })
    .join('\n\n');
}

function buildTranslatorPrompt(text, targetLang = 'auto') {
  const trimmed = text.trim();
  const cjkCount = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinCount = (trimmed.match(/[A-Za-z]/g) || []).length;
  const effectiveTarget =
    targetLang === 'zh'
      ? 'Simplified Chinese'
      : targetLang === 'en'
        ? 'natural idiomatic English'
        : cjkCount > 0 && cjkCount >= latinCount * 0.35
          ? 'natural idiomatic English'
          : 'natural Simplified Chinese';

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const isShortEnglishTerm =
    effectiveTarget === 'Simplified Chinese' &&
    !trimmed.includes('\n') &&
    wordCount <= 3 &&
    trimmed.length <= 45 &&
    /^[A-Za-z0-9\s\-_'/.]+$/.test(trimmed);

  if (isShortEnglishTerm) {
    return (
      `Translate this English word/phrase to Simplified Chinese.\n` +
      `Line 1: accurate Chinese meaning(s) separated by "；".\n` +
      `Line 2 (optional, only if useful): brief part-of-speech / phonetic / nuance in 1 short line.\n` +
      `Output ONLY the result.\n\n` +
      `${trimmed}`
    );
  }

  return (
    `Translate into ${effectiveTarget}. Output ONLY the translation, preserving paragraph breaks and technical terms:\n\n` +
    `${trimmed}`
  );
}

class CodexAppServerClient {
  constructor() {
    this.codexBin = resolveCodexBinary();
    this.codexVersion = 'unknown';
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.turns = new Map();
    this.readyPromise = null;
    this.lastError = null;

    // Double-buffered warm thread state for consistent ~1.2s TTFT
    this.warmThread = null; // { id, model, effort, turns, busy, warmed, lastUsedAt }
    this.prewarming = false;
    this.lastUserActivityAt = Date.now();
    this.keepaliveTimer = null;
  }

  getVersion() {
    try {
      return execFileSync(this.codexBin, ['--version'], {
        encoding: 'utf8',
        timeout: 3000,
      }).trim();
    } catch {
      return 'unknown';
    }
  }

  async ensureReady() {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = this._start();
    try {
      await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
    return this.readyPromise;
  }

  async _start() {
    this.codexVersion = this.getVersion();
    const proxyEnv = detectSystemProxy();
    const catalogPath = prepareStaticModelCatalog();

    const args = [
      'app-server',
      ...(catalogPath ? ['-c', `model_catalog_json="${catalogPath}"`] : []),
      '-c',
      'mcp_servers.node_repl.enabled=false',
      '-c',
      'notify=[]',
      '-c',
      'suppress_unstable_features_warning=true',
      '-c',
      'check_for_update_on_startup=false',
      '-c',
      'web_search="disabled"',
      '--enable',
      'skip_host_skill_discovery',
      ...DISABLE_FEATURES.flatMap((f) => ['--disable', f]),
    ];

    const proc = spawn(this.codexBin, args, {
      cwd: tmpdir(),
      env: {
        ...process.env,
        ...proxyEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;
    this.lastError = null;
    this.warmThread = null;

    const rl = createInterface({ input: proc.stdout });
    rl.on('line', (line) => this._handleLine(line));

    proc.stderr.on('data', (chunk) => {
      const msg = chunk.toString('utf8').trim();
      if (msg && /ERROR|fatal|panic/i.test(msg)) {
        this.lastError = msg.slice(0, 400);
        console.error('[codex stderr]', msg.slice(0, 300));
      }
    });

    proc.on('exit', (code, signal) => {
      console.error(`[codex] app-server exited (code=${code}, signal=${signal})`);
      const err = new Error(`Codex app-server exited (code=${code}, signal=${signal})`);
      for (const [, p] of this.pending) {
        p.reject(err);
      }
      this.pending.clear();
      for (const [, t] of this.turns) {
        t.onError(err);
      }
      this.turns.clear();
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
        this.warmThread = null;
      }
    });

    await this.request('initialize', {
      clientInfo: {
        name: 'selection-translator',
        title: 'Local Selection Translator',
        version: '1.2.0',
      },
      capabilities: {
        experimentalApi: false,
      },
    });
    this.notify('initialized', {});
    console.log(
      `[codex] app-server ready (${this.codexVersion}, catalog=${catalogPath ? 'static' : 'remote'}, proxy=${proxyEnv.HTTPS_PROXY || process.env.HTTPS_PROXY || 'direct'})`
    );

    // Pre-warm default model+effort thread in background
    this.prewarmAndSwap(DEFAULT_MODEL, DEFAULT_EFFORT).catch((err) => {
      console.error('[codex] initial prewarm failed:', err.message);
    });

    this._startKeepaliveLoop();
  }

  _startKeepaliveLoop() {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = setInterval(() => {
      const now = Date.now();
      // Only keep prompt cache hot while user is actively reading (within 20 min of last translation)
      if (now - this.lastUserActivityAt > ACTIVE_WINDOW_MS) return;
      const slot = this.warmThread;
      if (!slot || slot.busy || !slot.warmed) return;
      if (now - slot.lastUsedAt < KEEPALIVE_INTERVAL_MS - 10_000) return;

      slot.busy = true;
      const t0 = Date.now();
      this._runTurnOnThread({
        threadId: slot.id,
        model: slot.model,
        effort: slot.effort,
        prompt: 'Translate to Simplified Chinese:\nOK',
      })
        .then(() => {
          slot.lastUsedAt = Date.now();
          slot.turns += 1;
          slot.busy = false;
          console.log(`[codex] keepalive ok (${slot.model}/${slot.effort}, ${Date.now() - t0}ms)`);
          if (slot.turns >= WARM_THREAD_MAX_TURNS) {
            this.prewarmAndSwap(slot.model, slot.effort).catch(() => {});
          }
        })
        .catch(() => {
          slot.busy = false;
          this.prewarmAndSwap(slot.model, slot.effort).catch(() => {});
        });
    }, 60_000);
  }

  async _createEphemeralThread(model) {
    const startRes = await this.request('thread/start', {
      model,
      ephemeral: true,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      cwd: tmpdir(),
      baseInstructions: BASE_INSTRUCTIONS,
      serviceTier: DEFAULT_SERVICE_TIER,
    });
    const threadId = startRes?.thread?.id || startRes?.threadId;
    if (!threadId) {
      throw new Error('Failed to start ephemeral Codex thread');
    }
    return threadId;
  }

  /**
   * Double-buffered warm thread creation: builds & warms a brand new thread first,
   * THEN atomically swaps it in and unsubscribes the old one, so user requests never hit a cold thread.
   */
  async prewarmAndSwap(model = DEFAULT_MODEL, effort = DEFAULT_EFFORT) {
    if (this.prewarming) return;
    this.prewarming = true;
    try {
      await this.ensureReady();
      const threadId = await this._createEphemeralThread(model);
      const t0 = Date.now();
      await this._runTurnOnThread({
        threadId,
        model,
        effort,
        prompt: 'Translate to Simplified Chinese:\nOK',
      });
      const old = this.warmThread;
      this.warmThread = {
        id: threadId,
        model,
        effort,
        turns: 1,
        busy: false,
        warmed: true,
        lastUsedAt: Date.now(),
      };
      console.log(`[codex] warm thread ready (${model}/${effort}, ${Date.now() - t0}ms)`);
      if (old && old.id !== threadId && !old.busy) {
        this.request('thread/unsubscribe', { threadId: old.id }).catch(() => {});
      }
    } finally {
      this.prewarming = false;
    }
  }

  _send(obj) {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) {
      throw new Error('Codex app-server is not running');
    }
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`Codex RPC timeout on ${method}`));
        }
      }, REQUEST_TIMEOUT_MS);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    this._send({ jsonrpc: '2.0', method, params });
  }

  _handleLine(line) {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (msg.id !== undefined && !msg.method) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) {
          p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          p.resolve(msg.result);
        }
      }
      return;
    }

    if (msg.id !== undefined && msg.method) {
      try {
        this._send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Translator client does not support tool approvals' },
        });
      } catch {}
      return;
    }

    const { method, params } = msg;
    if (!method || !params) return;

    const threadId = params.threadId;
    const handler = threadId ? this.turns.get(threadId) : null;
    if (!handler) return;

    if (method === 'item/agentMessage/delta') {
      const delta = params.delta || '';
      if (delta) {
        handler.fullText += delta;
        handler.onDelta(delta);
      }
    } else if (method === 'item/completed') {
      const item = params.item;
      if (item && item.type === 'agentMessage' && typeof item.text === 'string' && !handler.fullText) {
        handler.fullText = item.text;
        handler.onDelta(item.text);
      }
    } else if (method === 'turn/completed') {
      const turn = params.turn || {};
      this.turns.delete(threadId);
      if (turn.status === 'failed') {
        const errMsg = turn.error?.message || 'Translation failed';
        handler.onError(new Error(errMsg));
      } else {
        handler.onDone(handler.fullText.trim(), turn.status || 'completed');
      }
    }
  }

  async _runTurnOnThread({ threadId, model, effort, prompt, onDelta, signal }) {
    let turnId = null;

    const resultPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.turns.delete(threadId);
        reject(new Error('Translation timed out'));
      }, REQUEST_TIMEOUT_MS);

      this.turns.set(threadId, {
        fullText: '',
        onDelta: (delta) => onDelta?.(delta),
        onDone: (finalText) => {
          clearTimeout(timer);
          resolve(finalText);
        },
        onError: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });

    const onAbort = () => {
      if (turnId) {
        this.request('turn/interrupt', { threadId, turnId }).catch(() => {});
      }
      const h = this.turns.get(threadId);
      if (h) {
        this.turns.delete(threadId);
        h.onError(new Error('Aborted'));
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const turnRes = await this.request('turn/start', {
        threadId,
        model,
        effort,
        approvalPolicy: 'never',
        serviceTier: DEFAULT_SERVICE_TIER,
        input: [{ type: 'text', text: prompt }],
      });
      turnId = turnRes?.turn?.id || turnRes?.turnId || null;

      if (signal?.aborted) {
        onAbort();
      }

      return await resultPromise;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async translateStream({ text, targetLang, model, effort, onDelta, signal }) {
    await this.ensureReady();
    this.lastUserActivityAt = Date.now();

    const prompt = buildTranslatorPrompt(text, targetLang);

    let useWarm = false;
    let threadId = null;
    let warmSlot = null;

    if (
      this.warmThread &&
      !this.warmThread.busy &&
      this.warmThread.model === model &&
      this.warmThread.effort === effort
    ) {
      warmSlot = this.warmThread;
      warmSlot.busy = true;
      threadId = warmSlot.id;
      useWarm = true;
    } else if (!this.warmThread && !this.prewarming) {
      threadId = await this._createEphemeralThread(model);
      warmSlot = { id: threadId, model, effort, turns: 0, busy: true, warmed: false, lastUsedAt: Date.now() };
      this.warmThread = warmSlot;
      useWarm = true;
    } else {
      // Different model/effort or concurrent request: run on its own thread and schedule warm swap if needed
      threadId = await this._createEphemeralThread(model);
      if (this.warmThread && (this.warmThread.model !== model || this.warmThread.effort !== effort)) {
        setTimeout(() => this.prewarmAndSwap(model, effort).catch(() => {}), 200);
      }
    }

    let failed = false;
    try {
      const finalText = await this._runTurnOnThread({
        threadId,
        model,
        effort,
        prompt,
        onDelta,
        signal,
      });
      return finalText;
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      if (useWarm && warmSlot) {
        warmSlot.turns += 1;
        warmSlot.warmed = !failed;
        warmSlot.lastUsedAt = Date.now();
        warmSlot.busy = false;

        if (failed || signal?.aborted) {
          if (this.warmThread === warmSlot) this.warmThread = null;
          this.request('thread/unsubscribe', { threadId }).catch(() => {});
          setTimeout(() => this.prewarmAndSwap(model, effort).catch(() => {}), 100);
        } else if (warmSlot.turns >= WARM_THREAD_MAX_TURNS) {
          // Keep current warmSlot usable while a fresh one warms up in the background!
          setTimeout(() => this.prewarmAndSwap(model, effort).catch(() => {}), 100);
        }
      } else {
        this.request('thread/unsubscribe', { threadId }).catch(() => {});
      }
    }
  }

  shutdown() {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM');
    }
  }
}

// Persistent LRU translation cache (instant 1ms repeat lookups across restarts)
const cache = new Map();
let saveTimer = null;

function loadDiskCache() {
  try {
    if (!existsSync(DISK_CACHE_PATH)) return;
    const entries = JSON.parse(readFileSync(DISK_CACHE_PATH, 'utf8'));
    if (Array.isArray(entries)) {
      for (const [k, v] of entries.slice(-CACHE_MAX)) {
        if (typeof k === 'string' && typeof v === 'string') {
          cache.set(k, v);
        }
      }
    }
  } catch {}
}

function scheduleDiskCacheSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
      writeFileSync(DISK_CACHE_PATH, JSON.stringify(Array.from(cache.entries())));
    } catch {}
  }, 1500);
}

function cacheGet(key) {
  if (!cache.has(key)) return null;
  const val = cache.get(key);
  cache.delete(key);
  cache.set(key, val);
  return val;
}

function cacheSet(key, val) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  if (cache.size > CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
  scheduleDiskCacheSave();
}

loadDiskCache();

const client = new CodexAppServerClient();

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('http://127.0.0.1') ||
    origin.startsWith('http://localhost')
  );
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Forbidden origin' }));
    return;
  }

  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    const ready = Boolean(client.proc && !client.proc.killed);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        ready,
        warmReady: Boolean(client.warmThread?.warmed),
        warmModel: client.warmThread?.model ?? DEFAULT_MODEL,
        warmEffort: client.warmThread?.effort ?? DEFAULT_EFFORT,
        warmTurns: client.warmThread?.turns ?? 0,
        serviceTier: DEFAULT_SERVICE_TIER,
        codexBin: client.codexBin,
        codexVersion: client.codexVersion,
        defaultModel: DEFAULT_MODEL,
        defaultEffort: DEFAULT_EFFORT,
        cacheSize: cache.size,
        lastError: client.lastError,
      })
    );
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/translate') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }

    const rawText = typeof body.text === 'string' ? body.text.trim() : '';
    if (!rawText) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Empty text' }));
      return;
    }

    const text = normalizeInputText(rawText, body.cleanPdf === true);
    if (text.length > MAX_TEXT_LENGTH) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Text too long (max ${MAX_TEXT_LENGTH} chars)` }));
      return;
    }

    const targetLang = ['auto', 'zh', 'en'].includes(body.targetLang) ? body.targetLang : 'auto';
    const model = ALLOWED_MODELS.has(body.model) ? body.model : DEFAULT_MODEL;
    const effort = ALLOWED_EFFORTS.has(body.effort) ? body.effort : DEFAULT_EFFORT;
    const stream = body.stream !== false;
    const noCache = body.noCache === true;

    const cacheKey = `${model}|${targetLang}|${text}`;
    const started = Date.now();

    if (!noCache) {
      const cached = cacheGet(cacheKey);
      if (cached) {
        if (stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(`data: ${JSON.stringify({ type: 'delta', delta: cached })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              text: cached,
              model,
              effort,
              cached: true,
              durationMs: Date.now() - started,
            })}\n\n`
          );
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              text: cached,
              model,
              effort,
              cached: true,
              durationMs: Date.now() - started,
            })
          );
        }
        return;
      }
    }

    const ac = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        ac.abort();
      }
    });

    if (stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify({ type: 'start', model, effort })}\n\n`);

      try {
        const finalText = await client.translateStream({
          text,
          targetLang,
          model,
          effort,
          signal: ac.signal,
          onDelta: (delta) => {
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify({ type: 'delta', delta })}\n\n`);
            }
          },
        });
        if (finalText) {
          cacheSet(cacheKey, finalText);
        }
        if (!res.writableEnded) {
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              text: finalText,
              model,
              effort,
              cached: false,
              durationMs: Date.now() - started,
            })}\n\n`
          );
          res.end();
        }
      } catch (err) {
        if (!res.writableEnded && err.message !== 'Aborted') {
          res.write(`data: ${JSON.stringify({ type: 'error', error: err.message })}\n\n`);
          res.end();
        }
      }
    } else {
      try {
        const finalText = await client.translateStream({
          text,
          targetLang,
          model,
          effort,
          signal: ac.signal,
        });
        if (finalText) {
          cacheSet(cacheKey, finalText);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            text: finalText,
            model,
            effort,
            cached: false,
            durationMs: Date.now() - started,
          })
        );
      } catch (err) {
        if (!res.writableEnded) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      }
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, HOST, () => {
  console.log(`[server] Local Selection Translator listening on http://${HOST}:${PORT}`);
  client.ensureReady().catch((err) => {
    console.error('[server] Initial warm-up error:', err.message);
  });
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    client.shutdown();
    server.close(() => process.exit(0));
  });
}
