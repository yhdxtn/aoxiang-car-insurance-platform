// Purely local integration tests; wx.request is an in-memory queue, never a network call.
const test = require('node:test')
const assert = require('node:assert/strict')
const flush = () => new Promise((resolve) => setImmediate(resolve))

function mockMini(t, loggedIn = false) {
  const store = new Map(loggedIn ? [['tk.user', { id: 'A' }], ['tk.mode', 'live']] : [])
  store.set('tk.devApiOrigin', 'http://127.0.0.1:18080')
  const requests = []
  let listener, app, page
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: (key) => store.get(key),
    setStorageSync: (key, value) => store.set(key, value),
    removeStorageSync: (key) => store.delete(key),
    request: (r) => requests.push(r),
    onNetworkStatusChange(fn) { assert.equal(listener, undefined); listener = fn },
    offNetworkStatusChange(fn) { assert.equal(fn, listener); listener = undefined },
  }
  global.App = (def) => { app = def }
  global.Page = (def) => { page = def }
  global.getApp = () => app
  for (const id of ['../app', '../pages/home/index']) {
    delete require.cache[require.resolve(id)]
    require(id)
  }
  const api = require('../utils/api')
  if (loggedIn) api.setToken('test-A')
  page.setData = (patch) => Object.assign(page.data, patch)
  t.after(() => page.onHide())
  const all = (key) => requests.filter((r) => r.url.includes(key))
  const last = (key) => {
    const r = all(key).at(-1)
    assert.ok(r, 'missing mock request: ' + key)
    return r
  }
  const config = () => last('/public/config').success({ statusCode: 200, data: { mode: 'live' } })
  const sessions = (items = []) => last('/sessions?').success({ statusCode: 200, data: { items } })
  return { store, api, app, page, requests, all, last, config, sessions, network: (connected, type) => listener({ isConnected: connected, networkType: type }) }
}

test('游客不发私有请求；公开配置失败不挡登录，连点重试共用一个请求', async (t) => {
  const x = mockMini(t)
  const start = x.page.onShow()
  await flush()
  assert.equal(x.page.data.sessionState, 'guest')
  assert.equal(x.requests.length, 1)
  x.last('/public/config').fail({ errMsg: 'request:fail timeout https://private.test/?token=secret' })
  await start
  assert.match(x.page.data.configError, /TIMEOUT/)
  assert.doesNotMatch(x.page.data.configError, /secret|private|报价/)
  const a = x.page.loadConfig(), b = x.page.loadConfig()
  assert.equal(a, b)
  await flush()
  assert.equal(x.requests.length, 2)
  x.config()
  await a
  assert.equal(x.page.data.configState, 'ready')
  assert.equal(x.page.data.mode, 'live')
  assert.equal(x.page.data.sessionState, 'guest')
})

test('公开配置 503 只影响该区块；已登录记录保持可用，重试只读配置', async (t) => {
  const x = mockMini(t, true)
  const start = x.page.onShow()
  await flush()
  x.sessions([{ id: 's1', vehicleType: 'CAR', vehicle: { ownerName: 'private owner' } }])
  await flush()
  assert.equal(x.page.data.sessionState, 'ready')
  assert.equal(x.page.data.configState, 'loading')
  assert.doesNotMatch(JSON.stringify(x.page.data.sessions), /private/)
  x.last('/public/config').success({ statusCode: 503, data: { message: 'secret upstream response' } })
  await start
  assert.match(x.page.data.configError, /HTTP 503/)
  assert.doesNotMatch(x.page.data.configError, /secret/)
  const retry = x.page.loadConfig()
  await flush()
  x.config()
  await retry
  assert.equal(x.all('/sessions?').length, 1)
  assert.equal(x.page.data.sessions[0].id, 's1')
})

test('记录的错误、空列表分开显示；配置成功不等待记录请求', async (t) => {
  const x = mockMini(t, true)
  const start = x.page.onShow()
  await flush()
  x.config()
  await flush()
  assert.equal(x.page.data.configState, 'ready')
  assert.equal(x.page.data.sessionState, 'loading')
  x.last('/sessions?').success({ statusCode: 200, data: 'upstream HTML containing secret' })
  await start
  assert.match(x.page.data.sessionError, /DATA/)
  assert.doesNotMatch(x.page.data.sessionError, /secret/)
  const retry = x.page.loadSessions()
  assert.equal(x.page.loadSessions(), retry)
  x.sessions([])
  await retry
  assert.equal(x.page.data.sessionState, 'ready')
  assert.deepEqual(x.page.data.sessions, [])
  assert.equal(x.page.data.sessionError, '')
  assert.equal(x.all('/public/config').length, 1)
})

test('真实的私有 401 清理全部账号缓存；首页切回游客而非网络故障', async (t) => {
  const x = mockMini(t, true)
  Object.assign(x.app.globalData, { user: {}, orderCache: {}, profileCache: {} })
  const start = x.page.onShow()
  await flush()
  x.config()
  x.last('/sessions?').success({ statusCode: 401, data: { message: 'expired' } })
  await start
  for (const key of ['tk.token', 'tk.user', 'tk.mode']) assert.equal(x.store.has(key), false)
  for (const key of ['user', 'orderCache', 'profileCache']) assert.equal(x.app.globalData[key], null)
  assert.equal(x.page.data.configState, 'ready')
  assert.equal(x.page.data.sessionState, 'guest')
  assert.match(x.page.data.authNotice, /重新登录/)
  assert.equal(x.page.data.sessionError, '')
})

test('旧用户的 401 和公共接口的 401 均不会清除新登录', async (t) => {
  const x = mockMini(t, true)
  const start = x.page.onShow()
  await flush()
  const old = x.last('/sessions?')
  x.api.setToken('test-B')
  const current = x.last('/sessions?')
  assert.notEqual(old, current)
  current.success({ statusCode: 200, data: { items: [{ id: 'for-B' }] } })
  old.success({ statusCode: 401, data: {} })
  x.last('/public/config').success({ statusCode: 401, data: {} })
  await start
  assert.equal(x.api.token(), 'test-B')
  assert.equal(x.page.data.sessions[0].id, 'for-B')
  assert.match(x.page.data.configError, /HTTP 401/)
  const auth = require('../utils/auth')
  auth.handleError(x.page, { status: 401, authenticated: false, message: 'public' })
  auth.handleError(x.page, { status: 401, authenticated: true, message: 'old' })
  assert.equal(x.api.token(), 'test-B')
})

test('重连先于旧请求失败时仅立即补试一次，重复在线事件不叠加请求', async (t) => {
  const x = mockMini(t, true)
  const start = x.page.onShow()
  await flush()
  x.sessions([])
  x.network(false)
  x.network(true)
  x.network(true)
  assert.equal(x.all('/public/config').length, 1)
  x.last('/public/config').fail({ errMsg: 'request:fail timeout' })
  await flush()
  assert.equal(x.all('/public/config').length, 2)
  x.last('/public/config').fail({ errMsg: 'request:fail timeout' })
  await start
  x.network(true)
  await flush()
  assert.equal(x.all('/public/config').length, 2)
  assert.equal(x.all('/sessions?').length, 1)
  assert.ok(x.requests.every((r) => r.method === 'GET'))
})

test('隐藏时移除网络监听，旧页面响应不覆盖新一轮记录', async (t) => {
  const x = mockMini(t, true)
  const first = x.page.onShow()
  await flush()
  const old = x.last('/sessions?')
  x.page.onHide()
  const second = x.page.onShow()
  await flush()
  x.sessions([{ id: 'new' }])
  old.success({ statusCode: 200, data: { items: [{ id: 'old' }] } })
  x.config()
  await Promise.all([first, second])
  assert.equal(x.page.data.sessions[0].id, 'new')
  assert.equal(x.all('/public/config').length, 1)
})

test('代理返回 200 HTML 必须视为配置失败；有网后只重试失败区块', async (t) => {
  const x = mockMini(t)
  const start = x.page.onShow()
  await flush()
  x.last('/public/config').success({ statusCode: 200, data: '<html>not config</html>' })
  await start
  assert.equal(x.app.globalData.config, null)
  assert.match(x.page.data.configError, /DATA/)
  x.network(false)
  x.network(true)
  await flush()
  assert.equal(x.requests.length, 2)
  x.config()
  await flush()
  assert.equal(x.page.data.configState, 'ready')
})

test('微信错误分类不泄露 URL/参数；报价仍保留结果未知保护', async (t) => {
  const x = mockMini(t, true)
  for (const [reason, kind] of [
    ['url not in domain list', 'DOMAIN'], ['ERR_CERT_AUTHORITY_INVALID', 'TLS'],
    ['time out', 'TIMEOUT'], ['ERR_NAME_NOT_RESOLVED', 'DNS'],
    ['ERR_INTERNET_DISCONNECTED', 'OFFLINE'], ['socket error', 'CONNECTION'],
  ]) {
    const request = x.api.post('/sessions/synthetic/quotes', {})
    x.last('/quotes').fail({ errMsg: 'request:fail ' + reason + ' https://sensitive.test/?token=private-value' })
    await assert.rejects(request, (e) => {
      assert.equal(e.code, 'NETWORK_UNKNOWN')
      assert.equal(e.kind, kind)
      assert.doesNotMatch(e.message, /sensitive|private|报价/)
      return true
    })
  }
})

test('报价发出后切换账号，滞后响应不暴露给新账号且保留查单保护', async (t) => {
  const x = mockMini(t, true)
  const pendingQuote = x.api.post('/sessions/synthetic/quotes', {})
  x.api.setToken('test-B')
  x.last('/quotes').success({ statusCode: 200, data: { quote: 'must-not-cross-accounts' } })
  await assert.rejects(pendingQuote, { code: 'NETWORK_UNKNOWN' })
  assert.equal(x.api.token(), 'test-B')
})

function fakeClock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  return async (ms) => { t.mock.timers.tick(ms); await flush() }
}

test('短后台复用配置；长后台没有心跳，回来后等待真实新响应而非缓存报好', async (t) => {
  const tick = fakeClock(t)
  const x = mockMini(t)
  const start = x.page.onShow()
  await flush(); x.config(); await start
  x.page.onHide(); x.app.onHide()
  await tick(30_000)
  x.app.onShow(); await x.page.onShow()
  assert.equal(x.requests.length, 1)
  x.page.onHide(); x.app.onHide()
  await tick(3600_000)
  assert.equal(x.requests.length, 1)
  const resumed = x.app.onShow(), returned = x.page.onShow()
  await flush()
  assert.equal(x.requests.length, 2)
  assert.equal(x.page.data.configState, 'loading')
  assert.equal(x.app.globalData.config, null)
  x.last('/public/config').success({ statusCode: 503, data: {} })
  await Promise.all([resumed, returned])
  assert.equal(x.page.data.configState, 'error')
  assert.equal(x.page.data.sessionState, 'guest')
})

test('长后台前未结束的读取不能阻塞恢复或污染新配置', async (t) => {
  const tick = fakeClock(t)
  const x = mockMini(t)
  const first = x.page.onShow()
  await flush()
  const old = x.last('/public/config')
  x.page.onHide(); x.app.onHide()
  await tick(5 * 60_000)
  const resumed = x.app.onShow(), returned = x.page.onShow()
  await flush(); assert.equal(x.requests.length, 2)
  x.config()
  await Promise.all([resumed, returned])
  old.success({ statusCode: 200, data: { mode: 'demo' } })
  await first
  assert.equal(x.page.data.mode, 'live')
  assert.equal(x.app.globalData.config.mode, 'live')
})

test('Wi-Fi 切蜂窝即使仍在线也通过真实 GET 验证；抖动合并，失败不报恢复', async (t) => {
  const tick = fakeClock(t)
  const x = mockMini(t)
  const start = x.page.onShow()
  await flush(); x.config(); await start
  x.network(true, 'wifi')
  await flush(); x.config(); await flush()
  assert.equal(x.requests.length, 2)
  x.network(true, '4g'); x.network(true, '4g'); x.network(true, '5g')
  await tick(1999); assert.equal(x.requests.length, 2)
  await tick(1); assert.equal(x.requests.length, 3)
  assert.equal(x.page.data.configState, 'loading')
  x.last('/public/config').fail({ errMsg: 'request:fail tls certificate' })
  await flush(); await tick(60_000)
  assert.equal(x.requests.length, 3)
  assert.match(x.page.data.configError, /TLS/)
  assert.equal(x.app.globalData.config, null)
  assert.ok(x.requests.every((r) => r.method === 'GET' && !r.header.Authorization))
})

test('瞬时网络/网关故障只自动补两次读取，退避 1s、4s；耗尽后仅手动重试', async (t) => {
  const tick = fakeClock(t)
  const x = mockMini(t, true)
  const fail = async () => {
    x.last('/public/config').success({ statusCode: 503, data: {} })
    x.last('/sessions?').fail({ errMsg: 'request:fail timeout' })
    await flush()
  }
  const start = x.page.onShow()
  await flush(); await fail(); await start
  await tick(999); assert.equal(x.requests.length, 2)
  await tick(1); assert.equal(x.requests.length, 4)
  await fail()
  await tick(3999); assert.equal(x.requests.length, 4)
  await tick(1); assert.equal(x.requests.length, 6)
  await fail(); await tick(3600_000)
  assert.equal(x.requests.length, 6)
  const manual = x.page.retryConfig()
  await flush(); x.config(); await manual
  assert.equal(x.requests.length, 7)
  assert.equal(x.page.data.configState, 'ready')
  assert.ok(x.requests.every((r) => r.method === 'GET'))
})

test('离线/隐藏取消延迟读取；过期账号保持游客，不自动换票或提交报价', async (t) => {
  const tick = fakeClock(t)
  const x = mockMini(t, true)
  const start = x.page.onShow()
  await flush(); x.config()
  x.last('/sessions?').fail({ errMsg: 'request:fail timeout' })
  await start
  x.network(false, 'none')
  await tick(10_000)
  assert.equal(x.requests.length, 2)
  x.network(true, '4g')
  await flush()
  x.last('/sessions?').success({ statusCode: 401, data: {} })
  x.last('/public/config').fail({ errMsg: 'request:fail timeout' })
  await flush()
  assert.equal(x.page.data.sessionState, 'guest')
  x.page.onHide(); x.app.onHide()
  await tick(600_000)
  assert.equal(x.requests.length, 4)
  const resumed = x.app.onShow(), returned = x.page.onShow()
  await flush(); x.config(); await Promise.all([resumed, returned])
  await tick(600_000)
  assert.equal(x.requests.length, 5)
  assert.equal(x.page.data.sessionState, 'guest')
  assert.equal(x.api.token(), '')
  assert.ok(x.requests.every((r) => r.method === 'GET' && !/auth|quotes/.test(r.url)))
})
