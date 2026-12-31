/**
 * Gemini 网页对话控制台面板（纯浏览器 ES 模块，使用宿主注入的 ctx.ui 与 ctx.invoke）。
 */

const ZH = {
  title: 'Gemini 网页对话',
  desc: '仅面向 gemini.google.com。使用独立 Edge profile 与 CDP 端口（默认 9412），与 webai 完全隔离。',
  checkLogin: '检测登录',
  login: '登录（打开窗口）',
  logout: '退出登录',
  closeBrowser: '关闭浏览器',
  clearHistory: '清空记录',
  sendTitle: '单次验证 / 试发',
  sendDesc: '发送一条测试消息到目标对话（留空覆盖项则使用上方配置）。失败直接报错，不自动重试。',
  msgPlaceholder: '输入要发送给 Gemini 的测试消息…',
  urlPlaceholder: '可选：临时覆盖完整 URL',
  idPlaceholder: '可选：临时覆盖纯对话 ID',
  send: '发送',
  sending: '等待回复…',
  historyTitle: '最近记录',
  emptyHistory: '暂无记录。',
  needEnabled: '当前插件未启用：请先在上方配置中打开「启用」，桌宠才会获得 gemini_chat_send / gemini_chat_status 工具。',
  loginOpened: '已打开有窗 Edge，完成 Google 登录后直接关闭窗口即可，再点「检测登录」刷新状态。',
  loggedOut: '已清理 gemini.google.com 的登录数据。',
  browserClosed: '已关闭专属 Edge。',
};

const EN = {
  title: 'Gemini Web Chat',
  desc: 'Gemini web only (gemini.google.com). Uses an isolated Edge profile and CDP port (default 9412).',
  checkLogin: 'Check login',
  login: 'Sign in (window)',
  logout: 'Sign out',
  closeBrowser: 'Close browser',
  clearHistory: 'Clear history',
  sendTitle: 'Single test send',
  sendDesc: 'Send one test message to the target conversation. Fails fast with no auto-retry.',
  msgPlaceholder: 'Enter a test message for Gemini…',
  urlPlaceholder: 'Optional override URL',
  idPlaceholder: 'Optional override ID',
  send: 'Send',
  sending: 'Waiting…',
  historyTitle: 'Recent history',
  emptyHistory: 'No history yet.',
  needEnabled: 'Plugin is disabled. Enable it in the config above to expose gemini_chat_send / gemini_chat_status.',
  loginOpened: 'Browser window opened. Sign in to Google, close the window, then click "Check login".',
  loggedOut: 'Cleared login data for gemini.google.com.',
  browserClosed: 'Dedicated Edge closed.',
};

const STYLE = `
.gchat-meta { font-size: 12px; opacity: .78; margin: 6px 0 8px; word-break: break-all; }
.gchat-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.gchat-row input { flex: 1; min-width: 160px; }
.gchat-reply { white-space: pre-wrap; word-break: break-word; margin-top: 8px; max-height: 280px; overflow: auto; font-size: 13px; border: 1px solid rgba(128,128,128,.22); border-radius: 8px; padding: 8px; }
.gchat-hist { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.gchat-item { border: 1px solid rgba(128,128,128,.22); border-radius: 8px; padding: 6px 8px; font-size: 12px; }
.gchat-item > summary { cursor: pointer; }
.gchat-a { white-space: pre-wrap; margin-top: 6px; opacity: .88; }
.gchat-bad { color: #d9534f; }
`;

export function consolePanel(ctx) {
  const tx = ctx.language === 'en' ? EN : ZH;
  const ui = ctx.ui;

  const style = document.createElement('style');
  style.textContent = STYLE;
  ctx.root.appendChild(style);

  const sheet = ui.sheet({ title: tx.title, desc: tx.desc });
  ctx.root.appendChild(sheet.el);
  const body = sheet.body;

  const stats = ui.statgrid();
  body.appendChild(stats);

  const targetLine = ui.h('div', 'gchat-meta', '');
  body.appendChild(targetLine);

  const bar = ui.rowbar();
  const checkBtn = ui.button(tx.checkLogin, { size: 'sm' });
  const loginBtn = ui.button(tx.login, { size: 'sm', variant: 'primary' });
  const logoutBtn = ui.button(tx.logout, { size: 'sm', variant: 'danger' });
  const closeBtn = ui.button(tx.closeBrowser, { size: 'sm' });
  bar.append(checkBtn, loginBtn, logoutBtn, closeBtn);
  body.appendChild(bar);

  const notice = ui.msgline('');
  body.appendChild(notice);

  body.appendChild(ui.section(tx.sendTitle, tx.sendDesc));
  const ovRow = ui.h('div', 'gchat-row');
  const urlInput = ui.input({ type: 'text', placeholder: tx.urlPlaceholder });
  const idInput = ui.input({ type: 'text', placeholder: tx.idPlaceholder });
  ovRow.append(urlInput, idInput);
  body.appendChild(ovRow);

  const sendRow = ui.h('div', 'gchat-row');
  const msgInput = ui.input({ type: 'text', placeholder: tx.msgPlaceholder });
  const sendBtn = ui.button(tx.send, { size: 'sm', variant: 'primary' });
  sendRow.append(msgInput, sendBtn);
  body.appendChild(sendRow);

  const replyBox = ui.h('div', 'gchat-reply', '');
  replyBox.style.display = 'none';
  body.appendChild(replyBox);

  body.appendChild(ui.section(tx.historyTitle, ''));
  const histBar = ui.rowbar();
  const clearBtn = ui.button(tx.clearHistory, { size: 'sm' });
  histBar.append(clearBtn);
  body.appendChild(histBar);

  const histBox = ui.h('div', 'gchat-hist');
  body.appendChild(histBox);

  const say = (text, bad = false) => {
    notice.textContent = text || '';
    notice.classList.toggle('gchat-bad', bad);
  };

  const renderState = (s) => {
    if (!s) return;
    stats.replaceChildren();
    const loginText = s.login?.loggedIn === true ? '已登录' : s.login?.loggedIn === false ? '未登录' : '未确认';
    stats.append(
      ui.stat({ k: 'CDP 端口', v: String(s.browserPort ?? 9412) }),
      ui.stat({ k: '浏览器', v: s.browserOnline ? '在线' : '未启动' }),
      ui.stat({ k: '登录', v: loginText }),
      ui.stat({ k: '模式', v: s.headless ? '无头' : '有窗' }),
    );
    const t = s.target || {};
    targetLine.textContent = t.error
      ? `目标配置错误：${t.error}`
      : `当前目标：${t.url}（来源：${t.source || 'default'}）${s.login?.why ? ` · ${s.login.why}` : ''}`;
    targetLine.classList.toggle('gchat-bad', Boolean(t.error));
    if (!s.enabled && !notice.textContent) say(tx.needEnabled);
  };

  const renderHistory = (items) => {
    histBox.replaceChildren();
    if (!Array.isArray(items) || !items.length) {
      histBox.appendChild(ui.h('div', 'gchat-meta', tx.emptyHistory));
      return;
    }
    for (const it of items) {
      const d = document.createElement('details');
      d.className = 'gchat-item';
      const sum = document.createElement('summary');
      const status = it.ok ? `${it.seconds ?? 0}s` : 'FAIL';
      sum.textContent = `[${status}] ${it.message || ''}`;
      if (!it.ok) sum.classList.add('gchat-bad');
      const bodyEl = ui.h('div', 'gchat-a', it.ok ? `${it.actualUrl || it.targetUrl || ''}\n${it.reply || ''}` : (it.error || '失败'));
      d.append(sum, bodyEl);
      histBox.appendChild(d);
    }
  };

  const refresh = async () => {
    const s = await ctx.invoke('state', []);
    renderState(s);
    const h = await ctx.invoke('history', []);
    renderHistory(h?.items || []);
  };

  const runAction = async (fn, okMsg) => {
    try {
      const res = await fn();
      if (okMsg) say(okMsg);
      await refresh();
      return res;
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), true);
      return null;
    }
  };

  checkBtn.addEventListener('click', () => void runAction(async () => {
    say('正在检测登录状态…');
    const r = await ctx.invoke('checkLogin', []);
    say(r?.why || '检测完成', r?.loggedIn === false);
  }));
  loginBtn.addEventListener('click', () => void runAction(() => ctx.invoke('login', []), tx.loginOpened));
  logoutBtn.addEventListener('click', () => void runAction(() => ctx.invoke('logout', []), tx.loggedOut));
  closeBtn.addEventListener('click', () => void runAction(() => ctx.invoke('closeBrowser', []), tx.browserClosed));
  clearBtn.addEventListener('click', () => void runAction(() => ctx.invoke('clearHistory', []), '已清空记录'));

  sendBtn.addEventListener('click', async () => {
    const msg = (msgInput.value || '').trim();
    if (!msg) return say('请先输入测试消息', true);
    sendBtn.disabled = true;
    sendBtn.textContent = tx.sending;
    replyBox.style.display = 'none';
    try {
      const r = await ctx.invoke('send', [msg, (urlInput.value || '').trim(), (idInput.value || '').trim()]);
      replyBox.textContent = `${r.seconds}s | ${r.url}\n\n${r.reply}`;
      replyBox.style.display = 'block';
      say('发送成功');
      await refresh();
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), true);
      await refresh().catch(() => {});
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = tx.send;
    }
  });

  void refresh().catch((e) => say(e instanceof Error ? e.message : String(e), true));
  return () => {};
}

const client = { panels: { console: { mount: consolePanel } } };
export default client;
