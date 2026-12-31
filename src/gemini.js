/**
 * 单站 Gemini 网页端（gemini.google.com）CDP 驱动引擎。
 *
 * 原则：
 * - 独立 Edge profile、独立 CDP 端口，不依赖其他站点逻辑。
 * - 先检查当前标签页 URL：已在目标对话则直接发送，否则先导航到目标对话再发送。
 * - 仅抓取 model-response / message-content 等 AI 回复角色节点，避免误抓用户刚发出的消息。
 * - 失败直接抛出清晰错误，不做自动循环重试。
 */
import { Browser, sleep } from './browser.js';
import { GEMINI_DEFAULT_URL, GEMINI_ORIGIN, isSameGeminiTarget } from './url.js';

const MAX_REPLY = 12000;
const INPUT_SELECTOR = 'div.ql-editor[contenteditable="true"], rich-textarea div[contenteditable="true"], rich-textarea textarea, div[contenteditable="true"][role="textbox"]';
const MODEL_RESPONSE_SELECTOR = 'model-response message-content, model-response .model-response-text, model-response';
const SEND_BUTTON_SELECTOR = 'button[aria-label*="Send" i], button[aria-label*="发送"], button.send-button, button[data-test-id*="send" i]';

const clip = (s, n = MAX_REPLY) => (s.length <= n ? s : `${s.slice(0, n)}\n…（已截断，原文 ${s.length} 字）`);

function isSignedOutUrl(url) {
  return /^https:\/\/accounts\.google\.com\//i.test(url) || /\/signin/i.test(url);
}

function isNetworkErrorUrl(url) {
  return /^chrome-error:|ERR_(NAME_NOT_RESOLVED|CONNECTION|TIMED_OUT|INTERNET)/i.test(url);
}

export class GeminiEngine {
  constructor({ profileDir, port = 9412, headless = true, idleMs = 300_000, log }) {
    this.profileDir = profileDir;
    this.port = port;
    this.wantHeadless = headless;
    this.idleMs = idleMs;
    this.log = log || (() => {});
    this.browser = null;
    this.headed = null;
    this.tab = null;
    this.idleTimer = null;
  }

  async isAlive() {
    return this.browser ? await this.browser.alive() : false;
  }

  async currentMode() {
    if (!(await this.isAlive())) return null;
    return this.headed;
  }

  async ensure({ headless } = {}) {
    const want = headless ?? this.wantHeadless;
    const mode = await this.currentMode();
    if (mode !== null) {
      this.touch();
      return this.browser;
    }
    const browser = new Browser({ profileDir: this.profileDir, port: this.port, headless: want });
    await browser.launch();
    this.browser = browser;
    this.headed = !want;
    this.log(`Edge 已启动（port ${this.port}, ${want ? '无头' : '有窗'}）`);
    this.touch();
    return browser;
  }

  async shutdown() {
    this.clearIdle();
    if (this.tab) {
      await this.tab.close().catch(() => {});
      this.tab = null;
    }
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
    this.headed = null;
    await sleep(400);
  }

  touch() {
    if (!this.idleMs || this.idleMs <= 0) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.log('闲置超时，自动关闭专属 Edge');
      this.shutdown().catch(() => {});
    }, this.idleMs);
    if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref();
  }

  clearIdle() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async getTab(targetUrl = GEMINI_DEFAULT_URL) {
    if (this.tab) {
      try {
        await this.tab.eval('1');
        return this.tab;
      } catch {
        this.tab = null;
      }
    }
    const existing = await this.browser.findTab((t) => String(t.url || '').startsWith(GEMINI_ORIGIN));
    if (existing) {
      this.tab = await this.browser.attach(existing);
      await sleep(300);
      return this.tab;
    }
    this.tab = await this.browser.openTab(targetUrl);
    await this.tab.waitFor('document.readyState === "complete"', 25_000).catch(() => {});
    await sleep(600);
    return this.tab;
  }

  async ensureOnTarget(tab, targetUrl) {
    const cur = await tab.currentUrl();
    if (isSameGeminiTarget(cur, targetUrl)) {
      this.log(`当前已在目标对话：${cur}`);
      return cur;
    }
    this.log(`导航至目标对话：${targetUrl}（当前：${cur || '空'}）`);
    await tab.goto(targetUrl);
    await sleep(1200);
    return await tab.currentUrl();
  }

  async checkLogin(targetUrl = GEMINI_DEFAULT_URL) {
    await this.ensure();
    this.touch();
    const tab = await this.getTab(targetUrl);
    const cur = await this.ensureOnTarget(tab, targetUrl);
    if (isNetworkErrorUrl(cur)) {
      return { ok: false, loggedIn: null, url: cur, why: '无法访问 gemini.google.com（网络或代理异常）' };
    }
    if (isSignedOutUrl(cur)) {
      return { ok: true, loggedIn: false, url: cur, why: '被重定向至 Google 登录页' };
    }
    const info = await tab.eval(`(() => {
      const url = location.href;
      const body = (document.body?.innerText || '').slice(0, 600);
      const hasInput = Boolean(document.querySelector(${JSON.stringify(INPUT_SELECTOR)}));
      const buttons = [...document.querySelectorAll('a, button, [role="button"]')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
      });
      const signInBtn = buttons.some((el) => {
        const t = (el.innerText || el.getAttribute('aria-label') || '').trim();
        return /^(Sign in|登录)$/i.test(t);
      });
      return { url, hasInput, signInBtn, sample: body.slice(0, 120) };
    })()`).catch((e) => ({ error: e.message }));

    if (info?.error) {
      return { ok: false, loggedIn: null, url: cur, why: `读取页面失败：${info.error}` };
    }
    if (info.signInBtn && !info.hasInput) {
      return { ok: true, loggedIn: false, url: info.url, why: '页面显示登录按钮，尚未登录' };
    }
    if (info.hasInput && !info.signInBtn) {
      return { ok: true, loggedIn: true, url: info.url, why: '已登录（已检测到输入框）' };
    }
    if (info.signInBtn) {
      return { ok: true, loggedIn: false, url: info.url, why: '页面存在 Sign in/登录 入口，请先登录' };
    }
    return { ok: true, loggedIn: null, url: info.url, why: '页面状态不明确，请在面板中打开窗口确认' };
  }

  async openLogin(targetUrl = GEMINI_DEFAULT_URL) {
    const mode = await this.currentMode();
    if (mode === false) {
      await this.shutdown();
    }
    await this.ensure({ headless: false });
    const tab = await this.getTab(targetUrl);
    await tab.goto(targetUrl);
    await sleep(1000);
    await tab.send('Page.bringToFront').catch(() => {});
    return { ok: true, url: await tab.currentUrl() };
  }

  async logout() {
    if (!(await this.isAlive())) {
      return { ok: true, why: '浏览器未启动，无活动会话' };
    }
    const tab = await this.getTab(GEMINI_DEFAULT_URL);
    await tab.send('Network.enable').catch(() => {});
    await tab.send('Network.clearBrowserCookies', {}).catch(() => {});
    await tab.send('Storage.clearDataForOrigin', {
      origin: GEMINI_ORIGIN,
      storageTypes: 'cookies,local_storage,session_storage,indexeddb,service_workers,cache_storage',
    }).catch(() => {});
    await tab.goto(GEMINI_DEFAULT_URL).catch(() => {});
    return { ok: true, why: '已清理 gemini.google.com 的 Cookie 与本地存储' };
  }

  async #focusInput(tab) {
    return Boolean(await tab.eval(`(() => {
      const list = [...document.querySelectorAll(${JSON.stringify(INPUT_SELECTOR)})];
      const vis = list.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
      });
      const el = vis[vis.length - 1] || list[list.length - 1];
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      return true;
    })()`));
  }

  async #clearInput(tab) {
    return Boolean(await tab.eval(`(() => {
      const list = [...document.querySelectorAll(${JSON.stringify(INPUT_SELECTOR)})];
      const el = list.filter((n) => n.getBoundingClientRect().height > 4).pop();
      if (!el) return false;
      el.focus();
      if (typeof el.value === 'string' && typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(0, el.value.length);
        return true;
      }
      const sel = window.getSelection?.();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return true;
    })()`));
  }

  async #editorText(tab) {
    return String(await tab.eval(`(() => {
      const list = [...document.querySelectorAll(${JSON.stringify(INPUT_SELECTOR)})];
      const el = list.filter((n) => n.getBoundingClientRect().height > 4).pop();
      if (!el) return '';
      return String(el.value ?? el.innerText ?? '').trim();
    })()`).catch(() => ''));
  }

  async #clickSend(tab) {
    const pt = await tab.eval(`(() => {
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < innerHeight;
      };
      const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
      const cands = [...document.querySelectorAll(${JSON.stringify(SEND_BUTTON_SELECTOR)})].filter((el) => vis(el) && enabled(el));
      const el = cands[cands.length - 1];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`).catch(() => null);
    if (!pt) return false;
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none' });
    await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    return true;
  }

  /**
   * 仅抓取 AI 模型回复节点（严格排除 user-query 等用户消息容器）。
   * 返回数组 [{ index, text }]。
   */
  async #readModelReplies(tab) {
    const list = await tab.eval(`(() => {
      const blocks = [...document.querySelectorAll('model-response')];
      if (blocks.length > 0) {
        return blocks.map((block, index) => {
          const content = block.querySelector('message-content, .model-response-text') || block;
          const text = (content.innerText || content.textContent || '').trim();
          return { index, text };
        });
      }
      const fallback = [...document.querySelectorAll(${JSON.stringify(MODEL_RESPONSE_SELECTOR)})]
        .filter((el) => !el.closest('user-query, .query-content, [data-message-author-role="user"]'));
      return fallback.map((el, index) => ({
        index,
        text: (el.innerText || el.textContent || '').trim(),
      }));
    })()`).catch(() => []);
    return Array.isArray(list) ? list : [];
  }

  async #isStreaming(tab) {
    return Boolean(await tab.eval(`(() => {
      const buttons = [...document.querySelectorAll('button, [role="button"]')];
      return buttons.some((el) => {
        const r = el.getBoundingClientRect();
        if (r.height <= 4 || r.width <= 4) return false;
        const t = (el.innerText || el.getAttribute('aria-label') || '').trim();
        return /Stop response|Stop generating|停止回答|停止生成/i.test(t);
      });
    })()`).catch(() => false));
  }

  /**
   * 发送一条消息并等待最后一条 AI 回复稳定。
   * 失败时直接抛错，不做自动重试。
   */
  async send({ targetUrl, message, timeoutMs = 150_000, settleMs = 2800 }) {
    const text = String(message ?? '').trim();
    if (!text) throw new Error('消息内容为空');

    await this.ensure();
    this.touch();
    const tab = await this.getTab(targetUrl);
    const activeUrl = await this.ensureOnTarget(tab, targetUrl);

    if (isNetworkErrorUrl(activeUrl)) {
      throw new Error('无法打开 gemini.google.com（请检查网络或系统代理）');
    }
    if (isSignedOutUrl(activeUrl)) {
      const err = new Error('当前未登录 Gemini（被重定向到 Google 登录页）');
      err.code = 'NEEDS_LOGIN';
      throw err;
    }

    const ready = await this.#focusInput(tab);
    if (!ready) {
      const check = await this.checkLogin(targetUrl);
      if (check.loggedIn === false) {
        const err = new Error('当前未登录 Gemini，请先在插件面板点击「登录」');
        err.code = 'NEEDS_LOGIN';
        throw err;
      }
      throw new Error('页面上找不到 Gemini 输入框（可能页面未加载完、未登录或 DOM 已改版）');
    }

    const beforeReplies = await this.#readModelReplies(tab);
    const beforeCount = beforeReplies.length;
    const beforeLastText = beforeCount ? beforeReplies[beforeCount - 1].text : '';

    await this.#clearInput(tab);
    await tab.insertText(text);
    await sleep(300);

    const inserted = await this.#editorText(tab);
    if (!inserted) {
      throw new Error('向 Gemini 输入框写入文本失败');
    }

    let sent = await this.#clickSend(tab);
    await sleep(700);
    if (await this.#editorText(tab)) {
      await this.#focusInput(tab);
      await tab.pressEnter();
      await sleep(900);
      sent = !(await this.#editorText(tab));
    } else {
      sent = true;
    }
    if (!sent) {
      throw new Error('未能成功提交消息（输入框内容未清空）');
    }

    this.log(`消息已提交（目标：${activeUrl}，发送前回复数：${beforeCount}）`);

    const t0 = Date.now();
    let best = '';
    let lastChange = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      await sleep(800);
      const replies = await this.#readModelReplies(tab);
      const hasNewReply = replies.length > beforeCount;
      const last = replies.length ? replies[replies.length - 1].text : '';
      const candidate = hasNewReply ? last : (last && last !== beforeLastText ? last : '');

      if (candidate && candidate !== text && candidate !== best) {
        best = candidate;
        lastChange = Date.now();
      }

      const streaming = await this.#isStreaming(tab);
      if (best && !streaming && Date.now() - lastChange >= settleMs) {
        break;
      }
    }

    if (!best) {
      throw new Error(`等待 Gemini 回复超时（${Math.round((Date.now() - t0) / 1000)} 秒），未检测到新的 AI 回复节点`);
    }

    const finalUrl = await tab.currentUrl();
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    this.log(`收到 Gemini 回复（${seconds}s，${best.length} 字，url=${finalUrl}）`);
    return {
      reply: clip(best),
      url: finalUrl || activeUrl,
      seconds,
    };
  }
}
