const KEY = 'tk-admin-session';
export const API_BASE = (import.meta.env.VITE_API_BASE || '/api/v1').replace(/\/$/, '');
const responseCache = new Map();
const pendingGets = new Map();
let cacheVersion = 0;
function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}
function defaultCacheTtl(path) {
  if (path.startsWith('/public/config')) return 60000;
  if (path.startsWith('/organizations') || path.startsWith('/carriers')) return 15000;
  if (path.startsWith('/sessions') || path.startsWith('/auth/me') || path.startsWith('/shared220/'))
    return 0;
  return 2500;
}
export function invalidateCache() {
  cacheVersion++;
  responseCache.clear();
  pendingGets.clear();
}
export function session() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
}
export function saveSession(value) {
  invalidateCache();
  value ? sessionStorage.setItem(KEY, JSON.stringify(value)) : sessionStorage.removeItem(KEY);
}
export class ApiError extends Error {
  constructor(message, status, code, fields, existingQuoteId) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.existingQuoteId = existingQuoteId;
  }
}
export function query(values) {
  const q = new URLSearchParams();
  Object.entries(values).forEach(([k, v]) => {
    if (v !== '' && v !== null && v !== undefined) q.set(k, String(v));
  });
  return q.toString();
}
export async function request(path, options = {}) {
  const { method = 'GET', raw = false, signal, cacheTtl = defaultCacheTtl(path) } = options;
  if (method !== 'GET' || raw || signal) {
    if (method !== 'GET') invalidateCache();
    return fetchRequest(path, options);
  }
  const token = session()?.token || 'public';
  const key = `${token}:${path}`;
  const cached = responseCache.get(key);
  if (cacheTtl > 0 && cached && cached.expiresAt > Date.now()) return clone(cached.value);
  if (cacheTtl > 0 && cached) responseCache.delete(key);
  if (pendingGets.has(key)) return clone(await pendingGets.get(key));
  const requestVersion = cacheVersion;
  const pending = fetchRequest(path, options);
  pendingGets.set(key, pending);
  try {
    const value = await pending;
    if (cacheTtl > 0 && requestVersion === cacheVersion)
      responseCache.set(key, { value: clone(value), expiresAt: Date.now() + cacheTtl });
    return clone(value);
  } finally {
    if (pendingGets.get(key) === pending) pendingGets.delete(key);
  }
}
async function fetchRequest(
  path,
  { method = 'GET', body, timeout = 30000, signal, raw = false } = {},
) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const token = session()?.token;
    const headers = { Accept: raw ? 'image/*' : 'application/json' };
    // Backend discovery and login must not forward a stored token from the
    // previous backend when the local proxy target has changed.
    const publicRequest = [
      '/public/config',
      '/public/health',
      '/public/ready',
      '/auth/login',
    ].includes(path);
    if (token && !publicRequest) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined && !(body instanceof FormData))
      headers['Content-Type'] = 'application/json';
    const response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
    const requireSameLogin = () => {
      if (session()?.token !== token)
        throw new ApiError('登录状态已变化，请重新查看会话。', 0, 'AUTH_CHANGED');
    };
    requireSameLogin();
    if (response.status === 401 && token) {
      saveSession(null);
      window.dispatchEvent(new Event('tk:unauthorized'));
    }
    if (!response.ok) {
      let err = {};
      try {
        err = await response.json();
      } catch {}
      throw new ApiError(
        err.message || `请求失败（${response.status}）`,
        response.status,
        err.code,
        err.fieldErrors,
        err.existingQuoteId,
      );
    }
    const value = raw
      ? await response.blob()
      : response.status === 204
        ? {}
        : await response.json();
    requireSameLogin();
    return value;
  } catch (error) {
    if (error.name === 'AbortError')
      throw new ApiError('请求已取消或超时，请先刷新查看处理结果。', 0, 'TIMEOUT');
    if (error instanceof ApiError) throw error;
    throw new ApiError('网络连接失败，请检查服务器连接。', 0, 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
export const get = (path, options) => request(path, options);
export const post = (path, body, options = {}) =>
  request(path, { ...options, method: 'POST', body });
export const put = (path, body) => request(path, { method: 'PUT', body });
export const patch = (path, body) => request(path, { method: 'PATCH', body });
export const uid = () =>
  globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
