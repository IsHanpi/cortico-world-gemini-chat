/**
 * Gemini 网页端目标对话 URL / ID 校验与解析。
 *
 * 规则：
 * - 允许完整 URL（如 https://gemini.google.com/app/<id>）或纯 ID（如 1a2b3c4d5e）。
 * - 两者同时提供时，以完整 URL 为准。
 * - 域名必须为 gemini.google.com 且协议为 https:。
 * - 均留空时回退到默认页 https://gemini.google.com/app。
 */

export const GEMINI_ORIGIN = 'https://gemini.google.com';
export const GEMINI_DEFAULT_URL = 'https://gemini.google.com/app';
const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function normalizeConversationId(raw) {
  const id = String(raw ?? '').trim();
  if (!id) return '';
  if (!CONVERSATION_ID_RE.test(id)) {
    throw new Error(`目标对话 ID 格式不合法（仅允许字母、数字、下划线和连字符，长度 1–128）：${id}`);
  }
  return id;
}

export function normalizeConversationUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`目标对话 URL 格式不合法：${text}`);
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'gemini.google.com') {
    throw new Error(`目标对话 URL 必须属于 https://gemini.google.com，当前为：${text}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/app';
  if (cleanPath === '/app') {
    return GEMINI_DEFAULT_URL;
  }
  const match = /^\/app\/([^/]+)$/.exec(cleanPath);
  if (!match) {
    throw new Error(`目标对话 URL 路径应为 /app 或 /app/<id>，当前为：${parsed.pathname}`);
  }
  const id = normalizeConversationId(match[1]);
  return `${GEMINI_ORIGIN}/app/${id}`;
}

/**
 * 解析最终目标对话 URL。
 * 优先级：overrideUrl > overrideId > configUrl > configId > 默认页
 */
export function resolveTargetConversation({
  overrideUrl = '',
  overrideId = '',
  configUrl = '',
  configId = '',
} = {}) {
  const ovUrl = String(overrideUrl ?? '').trim();
  if (ovUrl) {
    const url = normalizeConversationUrl(ovUrl);
    return { url, id: extractConversationId(url), source: 'overrideUrl' };
  }
  const ovId = String(overrideId ?? '').trim();
  if (ovId) {
    const id = normalizeConversationId(ovId);
    return { url: `${GEMINI_ORIGIN}/app/${id}`, id, source: 'overrideId' };
  }
  const cfgUrl = String(configUrl ?? '').trim();
  if (cfgUrl) {
    const url = normalizeConversationUrl(cfgUrl);
    return { url, id: extractConversationId(url), source: 'targetConversationUrl' };
  }
  const cfgId = String(configId ?? '').trim();
  if (cfgId) {
    const id = normalizeConversationId(cfgId);
    return { url: `${GEMINI_ORIGIN}/app/${id}`, id, source: 'targetConversationId' };
  }
  return { url: GEMINI_DEFAULT_URL, id: '', source: 'default' };
}

export function extractConversationId(url) {
  try {
    const parsed = new URL(url);
    const match = /^\/app\/([^/]+)\/?$/.exec(parsed.pathname);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

/** 判断两个 Gemini URL 是否指向同一个目标页面/对话。 */
export function isSameGeminiTarget(currentUrl, targetUrl) {
  try {
    const cur = new URL(String(currentUrl || ''));
    const tgt = new URL(String(targetUrl || ''));
    if (cur.hostname.toLowerCase() !== 'gemini.google.com') return false;
    if (tgt.hostname.toLowerCase() !== 'gemini.google.com') return false;
    const curPath = cur.pathname.replace(/\/+$/, '') || '/';
    const tgtPath = tgt.pathname.replace(/\/+$/, '') || '/';
    return curPath === tgtPath;
  } catch {
    return false;
  }
}
