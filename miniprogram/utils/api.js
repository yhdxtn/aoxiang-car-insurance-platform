const config = require('../config')
const { inDevTools, DEV_ORIGIN_KEY, READ_ONLY_ORIGIN } = require('./api-environment')
const { BASE: sharedQuoteBase, validId, visibleConfig, canArchiveDocuments } = require('./shared-quote')
const motorcycle = require('./shared-motorcycle')
const TOKEN_KEY = 'tk.token'
const authObservers = new Set()
function onAuthChange(listener) {
  authObservers.add(listener)
  return () => authObservers.delete(listener)
}
function sharedConfig(value) {
  return value?.backendMode === 'shared220' && value.miniContract === 'shared220-v1' &&
    value.mode === 'live' && value.allowDemoLogin === false
}
function sharedPrincipal(user) {
  // The platform uses TENANT_USER for both staff and personal workbench accounts.
  return user?.principalType === 'TENANT_USER' && typeof user.userId === 'string' &&
    !!user.userId.trim() && typeof user.tenant?.id === 'string' && !!user.tenant.id.trim() &&
    (user.workbenchCustomer === undefined || typeof user.workbenchCustomer === 'boolean')
}
function binding(target = config.apiTarget) {
  const saved = wx.getStorageSync(TOKEN_KEY)
  // A legacy bare token has no verifiable origin. Require login after the upgrade.
  if (!target.base || !saved || saved.env !== target.env || saved.base !== target.base ||
      (target.sharedOnly && saved.backendMode !== 'shared220') ||
      (saved.backendMode === 'shared220' && typeof saved.workbenchCustomer !== 'boolean') ||
      !['standalone', 'shared220'].includes(saved.backendMode) ||
      typeof saved.value !== 'string' || !saved.value) return null
  return saved
}
function token() {
  return binding()?.value || ''
}
function isShared() {
  return binding()?.backendMode === 'shared220'
}
function isWorkbenchCustomer() {
  const saved = binding()
  return saved?.backendMode === 'shared220' && saved.workbenchCustomer === true
}
function targetKey() {
  const { env, base } = config.apiTarget
  return base ? env + ':' + base : ''
}
function setToken(value, backendMode = 'standalone', workbenchCustomer = false) {
  const { env, base, sharedOnly } = config.apiTarget
  if (!base || (sharedOnly && backendMode !== 'shared220') || !['standalone', 'shared220'].includes(backendMode) ||
      typeof value !== 'string' || !value) throw invalidResponse()
  wx.setStorageSync(TOKEN_KEY, { value, env, base, backendMode, workbenchCustomer })
  authObservers.forEach((listener) => listener())
}
function clearToken() {
  wx.removeStorageSync(TOKEN_KEY)
  authObservers.forEach((listener) => listener())
}
function endpoint(path) {
  const base = config.apiBaseUrl
  if (!base) throw Object.assign(new Error('当前版本未配置服务地址，请联系管理员'), { code: 'API_NOT_CONFIGURED' })
  return base.replace(/\/$/, '') + path
}
// Share a preflight only while it is running. A cached UI config must never
// authorize a later upload, login, or authenticated request after a proxy change.
const probes = new Map()
let probeGeneration = 0
function retireReleaseProbes() {
  probeGeneration++
  probes.clear()
}
function developerConnection() {
  const target = config.apiTarget
  if (target.env !== 'develop' || !target.base || !target.sharedOnly || !inDevTools(wx)) return ''
  return target.readOnlyProxy ? 'local' : 'public'
}
function switchDeveloperConnection(previous) {
  // Only the two fixed targets can be selected. Recheck after the confirmation dialog.
  if (!previous || previous !== developerConnection() || token()) return false
  retireReleaseProbes()
  // A token bound to the destination could otherwise become valid again on switching back.
  getApp().clearAuth()
  if (previous === 'local') wx.removeStorageSync(DEV_ORIGIN_KEY)
  else wx.setStorageSync(DEV_ORIGIN_KEY, READ_ONLY_ORIGIN)
  return developerConnection() === (previous === 'local' ? 'public' : 'local')
}
const verificationHints = {
  UNKNOWN: '未能确认正式服务，已停止发送业务数据，请稍后重试',
  NOT_MAPPED: '未找到小程序接口（404），请联系管理员检查服务映射',
  LOCAL_MISSING: '本机只读接口未找到（404），请检查代理服务',
  LOCAL_DOMAIN: '微信未允许访问本机地址，请切回正式服务',
  LOCAL_OFFLINE: '无法连接本机只读服务，请检查代理是否已启动',
}
function verificationError(kind = 'UNKNOWN') {
  // This is a pre-send failure, NOT an uncertain quote submission result.
  return Object.assign(new Error(verificationHints[kind]), { code: 'LIVE_CONFIG_UNVERIFIED', kind })
}
function verifyTarget(target) {
  const key = target.env + ':' + target.base
  if (probes.has(key)) return probes.get(key)
  const generation = probeGeneration
  // Deliberately raw GET: no token, query, payload, cookies from app storage,
  // or recursive call to the gated transport. Ignore potentially sensitive error bodies.
  const task = new Promise((resolve, reject) => {
    wx.request({
      url: target.base + '/public/config', method: 'GET', timeout: config.requestTimeout,
      enableCache: false, header: { 'Cache-Control': 'no-cache' },
      success(response) {
        if (response?.statusCode === 404 && target.sharedOnly)
          return reject(verificationError(target.readOnlyProxy ? 'LOCAL_MISSING' : 'NOT_MAPPED'))
        if (!response || response.statusCode !== 200) return reject(verificationError())
        const value = response.data
        if (!value || value.mode !== 'live' || value.allowDemoLogin !== false)
          return reject(Object.assign(new Error('服务未通过正式模式校验，已停止发送业务数据'), { code: 'BACKEND_MODE_MISMATCH' }))
        resolve(value)
      },
      fail: details => reject(verificationError(target.readOnlyProxy
        ? (networkError(details).kind === 'DOMAIN' ? 'LOCAL_DOMAIN' : 'LOCAL_OFFLINE') : undefined)),
    })
  }).then(value => {
    const now = config.apiTarget
    if (generation !== probeGeneration || now.env !== target.env || now.base !== target.base) throw verificationError()
    return value
  }).finally(() => { if (probes.get(key) === task) probes.delete(key) })
  probes.set(key, task)
  return task
}
// A workbench user can only access the existing Taikang draft, evidence and quote-only routes.
// Match each method and path; never extend access to other endpoints under the same prefix.
function workbenchQuoteRoute(method, path) {
  if (!path.startsWith(sharedQuoteBase)) return false
  const route = path.slice(sharedQuoteBase.length)
  if (method === 'GET') {
    if (route === '/organizations') return true
    const listing = /^(?:\/accounts|\/drafts)?\?organizationId=([a-fA-F0-9-]+)$/.exec(route)
    if (listing) return validId(listing[1])
  }
  if (!route.startsWith('/')) return method === 'POST' && route === ''
  const parts = route.slice(1).split('/')
  if (method === 'GET' && parts.length === 1) return validId(parts[0])
  if (parts.length === 2) {
    if (parts[0] === 'drafts' && validId(parts[1])) return method === 'GET' || method === 'POST'
    if (method === 'GET') return parts[0] === 'idempotency' && validId(parts[1])
    return method === 'POST' && validId(parts[0]) && parts[1] === 'coverage'
  }
  return parts[0] === 'drafts' && validId(parts[1]) && parts[2] === 'documents' &&
    ((method === 'GET' && parts.length === 3) || (method === 'POST' && parts.length === 4 && validId(parts[3])))
}
function gated({ method, path, auth, probeOnly, configRoute, demoLogin, wechat, documents }, send) {
  try {
    const target = config.apiTarget
    if (!target.base) throw Object.assign(new Error('当前版本未配置服务地址，请联系管理员'), { code: 'API_NOT_CONFIGURED' })
    const needsToken = auth && !probeOnly
    const session = needsToken ? binding(target) : null
    const owner = session?.value || ''
    if (needsToken && !owner) throw unauthorized()
    if (configRoute && !probeOnly) throw verificationError()
    const sharedLogin = path === '/mini/auth/login'
    const sharedPath = path.startsWith('/mini/') || path.startsWith('/shared220/')
    const shared = sharedLogin || session?.backendMode === 'shared220'
    const moto = path.startsWith(motorcycle.BASE)
    if (session?.backendMode === 'shared220') {
      // No administrative fallback for a personal account, even when the service advertises quotes.
      const personal = method === 'GET' &&
        /^\/shared220\/admin\/workbench\/me\/(?:quote-records|orders)\?page=(?:0|[1-9]\d*)&size=20$/.test(path)
      const identity = (method === 'GET' && path === '/auth/me') || (method === 'POST' && path === '/auth/logout')
      if (moto ? !session.workbenchCustomer || !motorcycle.allowedRoute(method, path) || !motorcycle.sharedOrigin(target)
        : session.workbenchCustomer ? !identity && !personal && !workbenchQuoteRoute(method, path)
        : path.startsWith('/shared220/admin/workbench/'))
        throw Object.assign(new Error('当前账号没有执行此操作的权限'), { code: 'FORBIDDEN', status: 403 })
    }
    if (target.sharedOnly && !shared && (!probeOnly || wechat)) throw verificationError()
    if (shared && !/^https:\/\//.test(target.base) &&
        !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(target.base))
      throw Object.assign(new Error('共享账号仅可通过 HTTPS 或本机服务登录'), { code: 'SHARED_REQUIRES_TLS' })
    if ((sharedPath && !shared) || (shared && !sharedPath && !['/auth/me', '/auth/logout'].includes(path)))
      throw verificationError()
    if (!shared && !target.sharedOnly && target.env === 'develop') return send(target.base + path, owner)
    if (demoLogin) throw Object.assign(new Error('体验版及正式版不支持演示账号登录'), { code: 'DEMO_LOGIN_DISABLED' })
    const generation = probeGeneration
    return verifyTarget(target).then(value => {
      const now = config.apiTarget
      if (generation !== probeGeneration || now.env !== target.env || now.base !== target.base) throw verificationError()
      if (target.sharedOnly) {
        if (!sharedConfig(value)) throw verificationError()
        // 公网映射必须到原 Java 应用；同版本的旧联调代理只能在本机显式使用，且必须只读。
        if (target.readOnlyProxy ? value.readOnly !== true || value.quoteOnlyAvailable !== false
          : value.dataSource !== 'insurance-platform') throw verificationError()
      }
      if (probeOnly && !wechat) return value
      if (shared ? !sharedConfig(value) : !!(value.backendMode || value.miniContract)) throw verificationError()
      if (probeOnly) return value
      if (path.startsWith('/shared220/quote-only/') && !(moto
        ? motorcycle.visibleConfig(value, session?.workbenchCustomer) : visibleConfig(value, session?.workbenchCustomer)))
        throw Object.assign(new Error('共享报价尚未开放'), { code: 'QUOTE_DISABLED' })
      if (documents && !canArchiveDocuments(value, session?.workbenchCustomer))
        throw Object.assign(new Error('证件识别尚未开放，请手动填写资料'), { code: 'OCR_DISABLED' })
      if (auth && (token() !== owner || (shared && isWorkbenchCustomer() !== session.workbenchCustomer)))
        throw accountChanged(false)
      return send(target.base + path, owner)
    })
  } catch (error) { return Promise.reject(error) }
}
function beforeWechatLogin() {
  return gated({ path: '/public/config', probeOnly: true, wechat: true }, () => Promise.resolve())
}
const networkHints = {
  OFFLINE: '网络未连接，请连接网络后重试',
  TIMEOUT: '连接超时，请稍后重试',
  DOMAIN: '微信未允许访问此服务域名，请联系管理员',
  TLS: '无法建立安全连接，请联系管理员检查服务证书',
  DNS: '服务域名暂时无法解析，请稍后重试',
  CONNECTION: '暂时无法连接服务，请检查网络或稍后重试',
}
function networkError(details) {
  // errMsg may include a URL, query values or a local file path. Never expose or log it.
  const msg = String((details && details.errMsg) || '')
  let kind = 'CONNECTION'
  if (/not in (?:the )?domain list|url not in domain|合法域名|域名不在/i.test(msg)) kind = 'DOMAIN'
  else if (/ssl|tls|certificate|cert_|证书/i.test(msg)) kind = 'TLS'
  else if (/time[\s_-]*out|timed out|超时/i.test(msg)) kind = 'TIMEOUT'
  else if (/dns|name_not_resolved|unknown host|主机名/i.test(msg)) kind = 'DNS'
  else if (/offline|not connected|internet_disconnected|network.*(?:unavailable|unreachable)|无网络|断网/i.test(msg)) kind = 'OFFLINE'
  // Quote submission relies on NETWORK_UNKNOWN to prevent double submission.
  return Object.assign(new Error(networkHints[kind]), { code: 'NETWORK_UNKNOWN', kind })
}
function homeError(error) {
  if (error && error.code === 'NETWORK_UNKNOWN' && Object.prototype.hasOwnProperty.call(networkHints, error.kind))
    return networkHints[error.kind] + '（' + error.kind + '）'
  if (error && error.code === 'API_NOT_CONFIGURED') return '当前版本未配置服务地址，请联系管理员（CONFIG）'
  if (error && error.code === 'BACKEND_MODE_MISMATCH') return '服务未通过正式模式校验，已停止发送业务数据'
  if (error && error.code === 'LIVE_CONFIG_UNVERIFIED')
    return Object.hasOwn(verificationHints, error.kind) ? verificationHints[error.kind] : verificationHints.UNKNOWN
  if (error && error.code === 'INVALID_RESPONSE') return '服务返回的数据格式不正确，请联系管理员（DATA）'
  if (error && Number.isInteger(error.status) && error.status >= 400 && error.status < 600)
    return '服务暂不可用（HTTP ' + error.status + '），请稍后重试'
  return '服务暂不可用，请稍后重试'
}
function invalidResponse() {
  return Object.assign(new Error('服务返回的数据格式不正确，请联系管理员'), { code: 'INVALID_RESPONSE' })
}
function unauthorized() {
  return Object.assign(new Error('请先登录'), { code: 'UNAUTHORIZED', status: 401 })
}
function accountChanged(preserveQuote) {
  // Not a 401 for the current user. Do not let a previous response log the new user out.
  // A quote started under the old account may still have been accepted.
  return Object.assign(new Error('登录状态已变化，请刷新后重试'), { code: preserveQuote ? 'NETWORK_UNKNOWN' : 'AUTH_CHANGED' })
}
function expireSession() {
  const app = typeof getApp === 'function' && getApp()
  if (app && typeof app.clearAuth === 'function') app.clearAuth()
  else {
    clearToken()
    wx.removeStorageSync('tk.user')
    wx.removeStorageSync('tk.mode')
  }
}
// The platform uses ProblemDetail. Neither detail nor its extensions are safe display text.
const problemHints = {
  AUTH_INVALID_CREDENTIALS: '用户名或密码不正确',
  AUTH_SESSION_INVALID: '登录状态已失效，请重新登录',
  UNAUTHORIZED: '登录状态已失效，请重新登录',
  FORBIDDEN: '当前账号没有执行此操作的权限',
  CSRF_INVALID: '安全校验已失效，请重新登录',
  VALIDATION_FAILED: '提交的资料格式不正确，请核对后重试',
  NOT_FOUND: '记录不存在或当前账号无权查看',
  CONFLICT: '资料状态已变化，请刷新后核对',
  MASTER_DATA_STALE_VERSION: '资料版本已变化，请重新读取后核对',
  TAIKANG_GROUP_NOT_READY: '泰康报价条件尚未就绪，请联系管理员',
  TAIKANG_WORKER_UNAVAILABLE: '泰康报价服务暂不可用，请联系管理员',
  INTERNAL_ERROR: '服务暂不可用，请稍后重试',
}
function errorOf(response) {
  let data = response.data
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch (_) {
      data = {}
    }
  }
  if (data && (Object.hasOwn(data, 'errorCode') || Object.hasOwn(data, 'detail'))) {
    const code = typeof data.errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(data.errorCode)
      ? data.errorCode : 'HTTP_' + response.statusCode
    const message = Object.hasOwn(problemHints, code) ? problemHints[code] : '请求未完成，请稍后重试'
    return Object.assign(new Error(message), { code, status: response.statusCode })
  }
  const error = new Error((data && data.message) || '请求未完成，请稍后重试')
  error.code = (data && data.code) || 'HTTP_' + response.statusCode
  error.status = response.statusCode
  error.fieldErrors = data && data.fieldErrors
  if (data && typeof data.existingQuoteId === 'string') error.existingQuoteId = data.existingQuoteId
  return error
}
// Only local transport evidence can release a pending write. Never infer this from a response code or message.
const unsentWrites = new WeakMap()
function writeWasNotSent(error, key) {
  return !!key && unsentWrites.get(error) === key
}
function validDocumentRoute(method, path, data) {
  const prefix = sharedQuoteBase + '/drafts/'
  if (!path.startsWith(prefix)) return false
  const parts = path.slice(prefix.length).split('/')
  if (!validId(parts[0]) || parts[1] !== 'documents') return false
  if (method === 'GET') return parts.length === 2 && data === undefined
  return method === 'POST' && parts.length === 3 && validId(parts[2]) &&
    Number.isSafeInteger(data?.expectedVersion) && data.expectedVersion > 0 &&
    typeof data.imageBase64 === 'string' && !!data.imageBase64
}
function request(method, path, data, authenticated = true, timeout) {
  const route = path.split(/[?#]/)[0]
  const probeOnly = method === 'GET' && path === '/public/config' && data === undefined
  const target = config.apiTarget
  if (probeOnly) authenticated = false
  if (route === '/mini/auth/login' && (authenticated || method !== 'POST' || path !== route))
    return Promise.reject(verificationError())
  // Shared identification is available only on the current version of an archived draft.
  const documents = path.startsWith('/shared220/') &&
    (route === '/shared220/ocr' || route.includes('/documents') || (data && Object.hasOwn(data, 'imageBase64')))
  const writeKey = method === 'POST' && path.startsWith('/shared220/quote-only/') &&
    (documents ? path : data?.idempotencyKey)
  let dispatched = false
  const gate = { method, path, auth: authenticated, documents, probeOnly, configRoute: route === '/public/config',
    demoLogin: route === '/auth/login' }
  const send = (url, value) => new Promise((resolve, reject) => {
    // Tenant, identity type and authorization are resolved by the existing backend.
    // A stale page or stored invitation cannot select them on a shared login.
    if (route === '/mini/auth/login') {
      if (typeof data?.username !== 'string' || !data.username.trim() || typeof data.password !== 'string' || !data.password)
        return reject(invalidResponse())
      data = { username: data.username.trim(), password: data.password }
    }
    if (path.startsWith(motorcycle.BASE) && !motorcycle.validBody(method, path, data))
      return reject(invalidResponse())
    dispatched = true
    wx.request({
      url,
      method,
      data,
      timeout: timeout || config.requestTimeout,
      header: Object.assign(
        { 'Content-Type': 'application/json' },
        authenticated ? { Authorization: 'Bearer ' + value } : {},
      ),
      success(response) {
        const now = config.apiTarget
        if (target.env !== now.env || target.base !== now.base || (authenticated && token() !== value))
          return reject(accountChanged(method === 'POST' && (/\/quotes$/.test(path) || path.startsWith('/shared220/quote-only/'))))
        if (method === 'GET' && path === '/auth/me' && authenticated && isShared() &&
            response.statusCode >= 200 && response.statusCode < 300 &&
            (!sharedPrincipal(response.data) || (response.data.workbenchCustomer === true) !== isWorkbenchCustomer())) {
          expireSession()
          return reject(accountChanged(false))
        }
        if (response.statusCode >= 200 && response.statusCode < 300)
          resolve(response.data)
        else {
          if (authenticated && response.statusCode === 401) expireSession()
          const error = errorOf(response)
          error.authenticated = authenticated
          reject(error)
        }
      },
      fail(details) {
        reject(networkError(details))
      },
    })
  })
  const result = documents && !validDocumentRoute(method, path, data)
    ? Promise.reject(verificationError()) : gated(gate, send)
  if (!writeKey) return result
  return result.catch(error => {
    if (dispatched) throw error
    // Concurrent requests can share one failed config probe; bind a fresh error to this request only.
    const blocked = error?.code ? Object.assign(new Error(error.message), { code: error.code, status: error.status })
      : verificationError()
    unsentWrites.set(blocked, writeKey)
    throw blocked
  })
}
function upload(sessionId, file, documentType, source, onProgress) {
  return gated({ path: '/sessions/' + encodeURIComponent(sessionId) + '/files', auth: true }, (url, value) => new Promise((resolve, reject) => {
    const task = wx.uploadFile({
      url,
      filePath: file.path,
      name: 'file',
      timeout: 90000,
      formData: { documentType, source },
      header: { Authorization: 'Bearer ' + value },
      success(response) {
        if (token() !== value) return reject(accountChanged())
        if (response.statusCode === 401) expireSession()
        if (response.statusCode >= 200 && response.statusCode < 300) {
          try {
            resolve(
              typeof response.data === 'string'
                ? JSON.parse(response.data)
                : response.data,
            )
          } catch (_) {
            reject(new Error('上传响应无法读取，请刷新会话检查资料'))
          }
        } else reject(errorOf(response))
      },
      fail(details) {
        reject(networkError(details))
      },
    })
    if (onProgress && task.onProgressUpdate) task.onProgressUpdate(onProgress)
  }))
}
function download(fileId) {
  return gated({ path: '/files/' + encodeURIComponent(fileId), auth: true }, (url, value) => new Promise((resolve, reject) => {
    wx.downloadFile({
      url,
      header: { Authorization: 'Bearer ' + value },
      timeout: 30000,
      success(response) {
        if (token() !== value) return reject(accountChanged())
        if (response.statusCode === 401) {
          expireSession()
          return reject(unauthorized())
        }
        if (response.statusCode === 200 && response.tempFilePath)
          resolve(response.tempFilePath)
        else reject(new Error('图片读取失败或无权访问'))
      },
      fail(details) {
        reject(networkError(details))
      },
    })
  }))
}
function query(params) {
  return Object.keys(params || {})
    .filter(
      (key) =>
        params[key] !== undefined && params[key] !== null && params[key] !== '',
    )
    .map(
      (key) => encodeURIComponent(key) + '=' + encodeURIComponent(params[key]),
    )
    .join('&')
}
module.exports = {
  isWorkbenchCustomer,
  developerConnection,
  switchDeveloperConnection,
  isShared,
  targetKey,
  sharedConfig,
  sharedPrincipal,
  token,
  setToken,
  clearToken,
  onAuthChange,
  homeError,
  invalidResponse,
  endpoint,
  beforeWechatLogin,
  retireReleaseProbes,
  quoteWasNotSent: writeWasNotSent,
  writeWasNotSent,
  request,
  upload,
  download,
  query,
  get: (path, auth = true) => request('GET', path, undefined, auth),
  post: (path, data, timeout) =>
    request('POST', path, data || {}, true, timeout),
  put: (path, data) => request('PUT', path, data),
  patch: (path, data) => request('PATCH', path, data),
}
