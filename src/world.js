/**
 * Gemini 网页对话 World（独立插件，ID: gemini-chat）。
 * 只面向 gemini.google.com，使用专属 Edge + CDP，不与 cortico-world-webai 共享端口或 profile。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiEngine } from './gemini.js';
import { GEMINI_DEFAULT_URL, resolveTargetConversation } from './url.js';

const ID = 'gemini-chat';
const DEFAULTS = {
  enabled: false,
  targetConversationUrl: '',
  targetConversationId: '',
  headless: true,
  browserPort: 9412,
  askTimeoutSec: 150,
  idleShutdownSec: 300,
  maxHistory: 60,
};

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));

const ZH = {
  label: 'Gemini 网页对话',
  lamp: 'Edge',
  badgeTarget: '目标对话',
  badgeLogin: '登录状态',
  panelTitle: 'Gemini 网页对话',
  panelDesc: '只面向 gemini.google.com 的独立对话插件。登录态保存在专属 Edge profile 中，与外援（webai）完全隔离。',
  promptDocTitle: 'Gemini 网页对话状态',
  promptDocDesc: '当前目标对话与可用性说明。',
};

const EN = {
  label: 'Gemini Web Chat',
  lamp: 'Edge',
  badgeTarget: 'Target',
  badgeLogin: 'Sign-in',
  panelTitle: 'Gemini Web Chat',
  panelDesc: 'Standalone gemini.google.com chat World. Uses its own Edge profile and CDP port, isolated from webai.',
  promptDocTitle: 'Gemini Web Chat status',
  promptDocDesc: 'Current target conversation and availability.',
};

export class GeminiChatWorld {
  constructor(ctx) {
    this.id = ID;
    this.ctx = ctx;
    this.cfg = ctx?.cfg ?? {};
    this.engine = null;
    this.queue = Promise.resolve();
    this.lastError = null;
    this.loginCache = { loggedIn: null, url: '', why: '尚未检测登录状态', at: null };
    this.historyFile = ctx?.dataDir ? path.join(ctx.dataDir, 'history.json') : null;
    this.statusFile = ctx?.dataDir ? path.join(ctx.dataDir, 'login-status.json') : null;
    this.history = this.#loadJson(this.historyFile, []);
    const savedStatus = this.#loadJson(this.statusFile, null);
    if (savedStatus && typeof savedStatus === 'object') {
      this.loginCache = { ...this.loginCache, ...savedStatus };
    }
  }

  #raw(key) {
    const scoped = `worlds.${ID}.${key}`;
    const own = this.cfg?.[key];
    const v = own !== undefined && own !== null ? own : this.cfg?.[scoped];
    return v === undefined || v === null ? DEFAULTS[key] : v;
  }

  #str(key) {
    const v = this.#raw(key);
    return typeof v === 'string' ? v.trim() : '';
  }

  #bool(key) {
    const v = this.#raw(key);
    return typeof v === 'boolean' ? v : Boolean(DEFAULTS[key]);
  }

  #num(key, min, max) {
    const n = Number(this.#raw(key));
    if (!Number.isFinite(n)) return Number(DEFAULTS[key]) || min;
    return Math.min(Math.max(Math.round(n), min), max);
  }

  get enabled() {
    return this.#bool('enabled');
  }

  #loadJson(file, fallback) {
    if (!file) return fallback;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  #saveJson(file, value) {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
    } catch {}
  }

  #log(msg) {
    try {
      this.ctx?.log?.info?.(`[gemini-chat] ${msg}`);
    } catch {}
    if (!this.ctx?.dataDir) return;
    try {
      const file = path.join(this.ctx.dataDir, 'gemini-chat.log');
      const st = fs.statSync(file, { throwIfNoEntry: false });
      if (!st || st.size < 512 * 1024) {
        fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
      }
    } catch {}
  }

  #engine() {
    if (this.engine) return this.engine;
    const profileDir = path.join(this.ctx?.dataDir || process.cwd(), 'edge-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    this.engine = new GeminiEngine({
      profileDir,
      port: this.#num('browserPort', 1024, 65535),
      headless: this.#bool('headless'),
      idleMs: this.#num('idleShutdownSec', 0, 3600) * 1000,
      log: (m) => this.#log(m),
    });
    return this.engine;
  }

  resolveTarget(overrideUrl = '', overrideId = '') {
    return resolveTargetConversation({
      overrideUrl,
      overrideId,
      configUrl: this.#str('targetConversationUrl'),
      configId: this.#str('targetConversationId'),
    });
  }

  safeTargetSummary() {
    try {
      return this.resolveTarget();
    } catch (e) {
      return { url: GEMINI_DEFAULT_URL, id: '', source: 'invalid', error: e.message };
    }
  }

  async start() {
    this.#log(`已启动（enabled=${this.enabled}，port=${this.#num('browserPort', 1024, 65535)}）`);
  }

  async stop() {
    if (this.engine) {
      await this.engine.shutdown().catch(() => {});
      this.engine = null;
    }
  }

  envPromptVars() {
    const target = this.safeTargetSummary();
    const loginText = this.loginCache.loggedIn === true
      ? '已登录'
      : this.loginCache.loggedIn === false
        ? '未登录'
        : '未确认';
    return {
      'geminiChat.status': `状态：${this.enabled ? '已启用' : '未启用'}；登录：${loginText}；目标：${target.error ? `配置错误（${target.error}）` : target.url}`,
    };
  }

  sendQueued(message, overrideUrl = '', overrideId = '') {
    const run = () => this.#sendOnce(message, overrideUrl, overrideId);
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async #sendOnce(message, overrideUrl = '', overrideId = '') {
    const msg = String(message ?? '').trim();
    if (!msg) throw new Error('消息内容为空');
    if (msg.length > 8000) throw new Error('消息过长（超过 8000 字）');

    const target = this.resolveTarget(overrideUrl, overrideId);
    const timeoutMs = this.#num('askTimeoutSec', 20, 600) * 1000;
    const started = Date.now();

    try {
      const result = await this.#engine().send({
        targetUrl: target.url,
        message: msg,
        timeoutMs,
      });
      this.lastError = null;
      this.loginCache = { loggedIn: true, url: result.url, why: '最近一次发送成功', at: new Date().toISOString() };
      this.#saveJson(this.statusFile, this.loginCache);
      this.#pushHistory({
        at: new Date().toISOString(),
        ok: true,
        targetUrl: target.url,
        actualUrl: result.url,
        message: msg.slice(0, 500),
        reply: result.reply.slice(0, 2000),
        seconds: result.seconds,
      });
      return { ...result, target };
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (e?.code === 'NEEDS_LOGIN') {
        this.loginCache = { loggedIn: false, url: target.url, why: errMsg, at: new Date().toISOString() };
        this.#saveJson(this.statusFile, this.loginCache);
      }
      this.lastError = { at: new Date().toISOString(), message: errMsg, code: e?.code || '' };
      this.#pushHistory({
        at: new Date().toISOString(),
        ok: false,
        targetUrl: target.url,
        message: msg.slice(0, 500),
        reply: '',
        seconds: Math.round((Date.now() - started) / 100) / 10,
        error: errMsg,
      });
      throw e;
    }
  }

  #pushHistory(entry) {
    const keep = this.#num('maxHistory', 5, 200);
    this.history = [...this.history, entry].slice(-keep);
    this.#saveJson(this.historyFile, this.history);
  }

  async #status() {
    const target = this.safeTargetSummary();
    const browserOnline = this.engine ? await this.engine.isAlive() : false;
    return {
      enabled: this.enabled,
      browserPort: this.#num('browserPort', 1024, 65535),
      headless: this.#bool('headless'),
      askTimeoutSec: this.#num('askTimeoutSec', 20, 600),
      idleShutdownSec: this.#num('idleShutdownSec', 0, 3600),
      browserOnline,
      target,
      login: this.loginCache,
      lastError: this.lastError,
      historyCount: this.history.length,
    };
  }

  tools() {
    if (!this.enabled) return [];
    return [
      {
        name: 'gemini_chat_send',
        description: '通过专属 Edge + CDP 向 Gemini 网页端（gemini.google.com）发送一条消息，等待输出稳定后返回最后一条 AI 回复。失败直接返回错误，不自动循环重试。',
        tags: ['read'],
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            message: {
              type: 'string',
              description: '要发送给 Gemini 的完整消息内容（1–8000 字）。',
            },
            conversationUrl: {
              type: 'string',
              description: '可选：临时覆盖目标对话 URL（必须属于 https://gemini.google.com）。与 conversationId 同时传入时优先使用此项。',
            },
            conversationId: {
              type: 'string',
              description: '可选：临时覆盖目标对话 ID，自动拼接为 https://gemini.google.com/app/<id>。',
            },
          },
          required: ['message'],
        },
        handler: async (args) => {
          try {
            const r = await this.sendQueued(args?.message, args?.conversationUrl, args?.conversationId);
            return `[Gemini 网页对话] ${r.seconds}s | ${r.url}\n${r.reply}`;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            const hint = e?.code === 'NEEDS_LOGIN'
              ? '\n请先在 Coopanion「Gemini 网页对话」面板点击「登录」并完成 Google 登录。'
              : '';
            return { text: `Gemini 网页对话失败：${msg}${hint}`, failed: true };
          }
        },
      },
      {
        name: 'gemini_chat_status',
        description: '查看 Gemini 网页对话插件的启用状态、目标对话 URL/ID、CDP 端口、浏览器是否在线与上次登录检测结果。',
        tags: ['read'],
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        handler: async () => {
          const s = await this.#status();
          const loginStr = s.login.loggedIn === true ? '已登录' : s.login.loggedIn === false ? '未登录' : '未确认';
          const targetStr = s.target.error ? `配置错误：${s.target.error}` : `${s.target.url}（来源：${s.target.source}）`;
          return [
            `启用状态：${s.enabled ? '已启用' : '未启用'}`,
            `目标对话：${targetStr}`,
            `CDP 端口：${s.browserPort}（${s.browserOnline ? '在线' : '未启动'}，${s.headless ? '无头' : '有窗'}）`,
            `登录状态：${loginStr}${s.login.why ? `（${s.login.why}）` : ''}`,
            s.lastError ? `最近错误：${s.lastError.message}` : '最近错误：无',
          ].join('\n');
        },
      },
    ];
  }

  webUi(language = 'zh') {
    const t = language === 'en' ? EN : ZH;
    const target = this.safeTargetSummary();
    const loginVal = this.loginCache.loggedIn === true
      ? (language === 'en' ? 'Signed in' : '已登录')
      : this.loginCache.loggedIn === false
        ? (language === 'en' ? 'Not signed in' : '未登录')
        : (language === 'en' ? 'Unknown' : '未确认');
    return {
      label: t.label,
      lamps: [
        {
          label: t.lamp,
          state: this.engine?.browser ? 'online' : 'offline',
          hint: `CDP port ${this.#num('browserPort', 1024, 65535)}`,
        },
      ],
      badges: [
        { label: t.badgeLogin, value: loginVal, tone: this.loginCache.loggedIn === true ? 'on' : 'off' },
        { label: t.badgeTarget, value: target.id || (target.error ? 'ERR' : 'default'), tone: target.error ? 'off' : 'on' },
      ],
      panels: [
        { id: 'console', title: t.panelTitle, description: t.panelDesc, getMethods: ['state', 'history'] },
      ],
      promptDocs: [
        {
          key: `worlds.${ID}.envPrompt`,
          title: t.promptDocTitle,
          description: t.promptDocDesc,
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [{ name: 'geminiChat.status', description: '启用状态、登录状态与目标对话 URL' }],
        },
      ],
      config: [this.#configGroup(language)],
      invoke: (panel, method, args) => this.invoke(panel, method, args),
    };
  }

  #configGroup(language) {
    const en = language === 'en';
    return {
      id: `world:${ID}`,
      owner: `world:${ID}`,
      schema: {
        type: 'object',
        title: en ? 'Gemini Web Chat' : 'Gemini 网页对话',
        properties: {
          [`worlds.${ID}.enabled`]: {
            type: 'boolean',
            title: en ? 'Enable' : '启用',
            description: en ? 'Expose gemini_chat_send and gemini_chat_status tools.' : '启用后提供 gemini_chat_send 与 gemini_chat_status 工具。',
            'x-hot': true,
          },
          [`worlds.${ID}.targetConversationUrl`]: {
            type: 'string',
            title: en ? 'Target conversation URL' : '目标对话完整 URL',
            description: en
              ? 'Full URL like https://gemini.google.com/app/<id>. Takes precedence over targetConversationId.'
              : '形如 https://gemini.google.com/app/<id>。与「目标对话 ID」同时填写时以此项为准。',
            'x-hot': true,
          },
          [`worlds.${ID}.targetConversationId`]: {
            type: 'string',
            title: en ? 'Target conversation ID' : '目标对话纯 ID',
            description: en
              ? 'Pure conversation ID, automatically expanded to https://gemini.google.com/app/<id>.'
              : '纯对话 ID，插件会自动拼接为 https://gemini.google.com/app/<id>。留空则使用默认页。',
            'x-hot': true,
          },
          [`worlds.${ID}.headless`]: {
            type: 'boolean',
            title: en ? 'Headless mode' : '无头模式',
            description: en
              ? 'Hide browser window while sending. Login automatically opens a visible window.'
              : '发送消息时隐藏浏览器窗口；点击「登录」会自动切为有窗模式。',
            'x-hot': true,
          },
          [`worlds.${ID}.browserPort`]: {
            type: 'integer',
            title: en ? 'CDP port' : 'CDP 调试端口',
            description: en
              ? 'Dedicated Edge remote debugging port (default 9412, separate from webai 9411).'
              : '专属 Edge 的调试端口（默认 9412，避免与 webai 的 9411 冲突）。',
            minimum: 1024,
            maximum: 65535,
            'x-hot': true,
          },
          [`worlds.${ID}.askTimeoutSec`]: {
            type: 'integer',
            title: en ? 'Timeout (seconds)' : '等待回复上限',
            description: en ? 'Fail immediately if no stable AI reply arrives within this time.' : '超时未检测到稳定 AI 回复时直接报错返回，不自动重试。',
            minimum: 20,
            maximum: 600,
            'x-suffix': 's',
            'x-hot': true,
          },
          [`worlds.${ID}.idleShutdownSec`]: {
            type: 'integer',
            title: en ? 'Idle shutdown (seconds)' : '闲置自动关闭',
            description: en ? 'Close the dedicated Edge after idle seconds (0 disables).' : '闲置多久后自动关闭专属 Edge（填 0 表示不自动关闭）。',
            minimum: 0,
            maximum: 3600,
            'x-suffix': 's',
            'x-hot': true,
          },
        },
      },
    };
  }

  async invoke(panel, method, args = []) {
    const list = Array.isArray(args) ? args : [args];
    if (panel !== 'console') throw new Error(`未知面板：${panel}`);
    switch (method) {
      case 'state':
        return this.#status();
      case 'history':
        return { items: this.history.slice(-40).reverse() };
      case 'clearHistory':
        this.history = [];
        this.#saveJson(this.historyFile, this.history);
        return { ok: true };
      case 'checkLogin': {
        const target = this.resolveTarget();
        const res = await this.#engine().checkLogin(target.url);
        this.loginCache = { loggedIn: res.loggedIn, url: res.url || target.url, why: res.why || '', at: new Date().toISOString() };
        this.#saveJson(this.statusFile, this.loginCache);
        return { ...res, state: await this.#status() };
      }
      case 'login': {
        const target = this.resolveTarget();
        const res = await this.#engine().openLogin(target.url);
        return { ok: true, url: res.url, why: '窗口已打开，完成 Google 登录后关闭窗口即可' };
      }
      case 'logout': {
        const res = await this.#engine().logout();
        this.loginCache = { loggedIn: false, url: '', why: res.why, at: new Date().toISOString() };
        this.#saveJson(this.statusFile, this.loginCache);
        return res;
      }
      case 'send': {
        const message = String(list[0] ?? '').trim();
        const overrideUrl = String(list[1] ?? '').trim();
        const overrideId = String(list[2] ?? '').trim();
        return await this.sendQueued(message, overrideUrl, overrideId);
      }
      case 'closeBrowser': {
        await this.stop();
        return { ok: true };
      }
      default:
        throw new Error(`未知面板方法：console.${method}`);
    }
  }
}

export const GEMINI_CHAT = {
  id: ID,
  label: ZH.label,
  defaults: () => ({ ...DEFAULTS }),
  create: (ctx) => new GeminiChatWorld(ctx),
};

export default GEMINI_CHAT;
