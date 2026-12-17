// Exercises App/Page and the wx transport together. No network or real account.
const test = require('node:test')
const assert = require('node:assert/strict')
const api = require('../utils/api')
const origins = require('../api-origins')
const user = {
  principalType: 'TENANT_USER', userId: 'fixture-actor', displayName: '测试成员',
  tenant: { id: 'fixture-tenant', name: '测试租户' }, primaryOrganization: { name: '组织' },
}
const config = { backendMode: 'shared220', miniContract: 'shared220-v1',
  mode: 'live', allowDemoLogin: false, quoteOnlyAvailable: false, readOnly: true, dataSource: 'insurance-platform' }
const login = { backendMode: 'shared220', mode: 'live', token: 'fixture-handle', user }
function fixture(t, env = 'develop') {
  const state = { calls: [], navigations: [], config, login, store: new Map() }
  const previous = origins[env]
  if (env !== 'develop') origins[env] = 'https://mini.fixture.cn'
  const load = (path) => { delete require.cache[require.resolve(path)]; require(path) }
  global.App = value => { state.app = value }
  global.Page = value => { state.current = { ...value, setData(patch) { Object.assign(this.data, patch) } } }
  global.getApp = () => state.app
  global.getCurrentPages = () => [state.current]
  const navigate = ({ url }) => state.navigations.push(url)
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: env } }),
    getStorageSync: key => state.store.get(key),
    setStorageSync: (key, value) => state.store.set(key, value),
    removeStorageSync: key => state.store.delete(key),
    switchTab: navigate, navigateTo: navigate, redirectTo: navigate, showToast() {},
    request(options) {
      state.calls.push(options)
      const path = new URL(options.url).pathname
      if (path === '/api/v1/public/config') return options.success({ statusCode: 200, data: state.config })
      if (path === '/api/v1/mini/auth/login') return options.success({ statusCode: 200, data: state.login })
      if (path === '/api/v1/auth/me') return options.success({ statusCode: 200, data: state.login.user })
      assert.fail('Unexpected path ' + path)
    },
  }
  load('../app')
  state.page = name => { load('../pages/' + name + '/index'); return state.current }
  t.after(() => {
    api.retireReleaseProbes()
    origins[env] = previous
    for (const key of ['wx', 'App', 'Page', 'getApp', 'getCurrentPages']) delete global[key]
  })
  return state
}
for (const env of ['develop', 'trial', 'release']) test(env + ' 统一登录只提交用户名和密码；旧预取与客服会话不发起', async t => {
  const f = fixture(t, env)
  const page = f.page('login')
  await page.onLoad()
  assert.equal(page.data.shared, true)
  assert.equal('tenantCode' in page.data, false)
  page.setData({ username: ' member ', password: ' synthetic ' })
  await page.accountLogin()
  assert.equal(f.calls.length, 1)
  page.toggleAgree()
  await Promise.all([page.accountLogin(), page.accountLogin()])
  assert.deepEqual(f.calls.map(o => o.url.split('/api/v1')[1]), ['/public/config', '/public/config', '/mini/auth/login'])
  const request = f.calls.at(-1)
  assert.equal(request.method, 'POST')
  assert.equal(request.header.Authorization, undefined)
  assert.deepEqual(request.data, { username: 'member', password: ' synthetic ' })
  assert.equal(page.data.password, '')
  assert.equal(api.isShared(), true)
  assert.equal(f.app.globalData.user, user)
  assert.ok(!JSON.stringify([...f.store]).includes(' synthetic '))
  const home = f.page('home')
  await home.onShow()
  assert.equal(home.data.sessionState, 'shared')
  const type = { currentTarget: { dataset: { type: 'CAR' } } }
  home.start(type)
  assert.equal(f.navigations.at(-1), '/pages/home/index')
  home.resume()
  assert.equal(f.navigations.at(-1), '/pages/shared-history/index')
  f.config = { ...config, quoteOnlyAvailable: true, readOnly: false }
  await home.retryConfig()
  home.start(type)
  assert.equal(f.navigations.at(-1), '/pages/shared-quote/index')
  home.onHide()
  const orders = f.page('orders')
  orders.onShow()
  assert.equal(f.navigations.at(-1), '/pages/shared-history/index')
  const count = f.navigations.length
  orders.onShow()
  assert.equal(f.navigations.length, count, '返回订单页不循环跳转')
  const me = f.page('me')
  await me.load()
  assert.equal(me.data.user.name, user.displayName)
  assert.equal(me.data.user.orgName, user.primaryOrganization.name)
  assert.equal(f.calls.at(-1).header.Authorization, 'Bearer ' + login.token)
  assert.ok(f.calls.every(o => /\/(public\/config|mini\/auth\/login|auth\/me)$/.test(o.url)))
})
test('统一登录不能指定租户、身份或组织；空用户名和缺少密码不发送登录请求', async t => {
  const f = fixture(t)
  const page = f.page('login')
  await page.onLoad()
  page.toggleAgree()
  for (const input of [{ username: '   ', password: 'synthetic' }, { username: 'member', password: '' }]) {
    page.setData(input)
    await page.accountLogin()
    assert.equal(page.data.error, '请输入用户名和密码')
    assert.equal(f.calls.length, 1)
  }
  await api.request('POST', '/mini/auth/login', {
    username: ' member ', password: ' synthetic ', tenantCode: 'obsolete', role: 'ADMIN', organizationId: 'obsolete',
  }, false)
  assert.deepEqual(f.calls.at(-1).data, { username: 'member', password: ' synthetic ' })
})

test('旧独立开发环境仍使用显式开启的演示登录，不发送共享登录请求', async t => {
  const f = fixture(t)
  f.store.set('tk.devApiOrigin', 'http://127.0.0.1:18080')
  f.config = { mode: 'demo', allowDemoLogin: true }
  const standard = wx.request
  wx.request = o => {
    if (o.url.endsWith('/public/config')) return standard(o)
    f.calls.push(o)
    o.success({ statusCode: 200, data: { token: 'standalone-fixture', user: { id: 'legacy' }, mode: 'demo' } })
  }
  const page = f.page('login')
  await page.onLoad()
  assert.equal(page.data.shared, false)
  assert.equal(page.data.allowDemoLogin, true)
  page.toggleAgree()
  page.setData({ username: 'demo', password: 'synthetic' })
  await page.accountLogin()
  assert.equal(f.calls[1].url, 'http://127.0.0.1:18080/api/v1/auth/login')
  assert.equal(api.isShared(), false)
  assert.equal(api.token(), 'standalone-fixture')
})
test('共享预检失败、未开通、地址切换、明文内网与旧令牌均不发送业务数据', async t => {
  const f = fixture(t)
  f.store.set('tk.token', 'legacy')
  assert.equal(api.token(), '')
  api.setToken('fixture', 'shared220')
  await assert.rejects(api.post('/sessions', {}), { code: 'LIVE_CONFIG_UNVERIFIED' })
  await assert.rejects(api.upload('s', { path: 'a' }, 'AUTO', 'CHAT'), { code: 'LIVE_CONFIG_UNVERIFIED' })
  await assert.rejects(api.post('/shared220/quote-only/taikang/web-quotes', {}), { code: 'QUOTE_DISABLED' })
  f.config = { ...config, miniContract: undefined }
  await assert.rejects(api.get('/auth/me'), { code: 'LIVE_CONFIG_UNVERIFIED' })
  f.store.set('tk.devApiOrigin', 'http://192.168.1.42:18080')
  assert.equal(api.token(), '')
  await assert.rejects(api.get('/auth/me'), { code: 'UNAUTHORIZED' })
  await assert.rejects(api.request('POST', '/mini/auth/login', {}, false), { code: 'SHARED_REQUIRES_TLS' })
  assert.equal(f.calls.length, 2)
  assert.ok(f.calls.every(o => o.method === 'GET' && o.url.endsWith('/public/config') && !o.header.Authorization))
})
test('开发共享映射冷启动与业务请求共用匿名预检；404、HTML、旧代理或无来源均不转交资料', async t => {
  const f = fixture(t)
  api.setToken('fixture', 'shared220')
  let response
  wx.request = o => { f.calls.push(o); o.success(response) }
  const request = () => api.request('POST', '/mini/auth/login', { username: 'member', password: 'synthetic' }, false)
  for (response of [{ statusCode: 404, data: '<html>' }, { statusCode: 403 }, { statusCode: 200, data: '<html>' },
    { statusCode: 200, data: { ...config, dataSource: 'legacy-proxy' } },
    { statusCode: 200, data: { ...config, dataSource: undefined } }]) {
    f.calls.length = 0
    const results = await Promise.allSettled([api.get('/public/config'), request(), api.get('/auth/me'),
      api.post('/shared220/quote-only/taikang/web-quotes', { idempotencyKey: 'fixture' })])
    assert.ok(results.every(result => result.status === 'rejected'))
    assert.equal(f.calls.length, 1)
    const probe = f.calls[0]
    assert.equal(probe.method, 'GET')
    assert.equal(probe.url, 'https://management.astrogate.online/api/v1/public/config')
    assert.equal(probe.enableCache, false)
    assert.equal(probe.data, undefined)
    assert.deepEqual(probe.header, { 'Cache-Control': 'no-cache' })
  }
})

test('显式本机 18083 仅接受只读共享契约，切回公网时不复用代理令牌', async t => {
  const f = fixture(t)
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  f.store.set('tk.devApiOrigin', 'http://127.0.0.1:18083')
  f.config = { ...config, dataSource: 'local-proxy' }
  assert.throws(() => api.setToken('fixture', 'standalone'), { code: 'INVALID_RESPONSE' })
  const page = f.page('login')
  await page.onLoad()
  page.setData({ agreed: true, username: 'member', password: 'synthetic' })
  await page.accountLogin()
  assert.equal(api.isShared(), true)
  assert.equal(f.calls.at(-1).url, 'http://127.0.0.1:18083/api/v1/mini/auth/login')
  await assert.rejects(api.post('/shared220/quote-only/taikang/web-quotes', {}), { code: 'QUOTE_DISABLED' })
  f.config = { ...f.config, quoteOnlyAvailable: true, readOnly: false }
  await assert.rejects(api.post('/shared220/quote-only/taikang/web-quotes', {}), { code: 'LIVE_CONFIG_UNVERIFIED' })
  assert.equal(f.calls.filter(o => o.method === 'POST').length, 1)
  f.store.delete('tk.devApiOrigin')
  assert.equal(api.token(), '')
})

test('开发者工具首页 404 不自动换源；确认后只查回环只读配置，切回正式重新验证且不复用旧登录', async t => {
  const f = fixture(t)
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  const local = 'http://127.0.0.1:18083'
  const remote = origins.develop
  const localConfig = { ...config, dataSource: 'local-proxy' }
  const dialogs = []
  wx.showModal = dialog => dialogs.push(dialog)
  wx.request = o => {
    f.calls.push(o)
    o.success(o.url.startsWith(local) ? { statusCode: 200, data: localConfig }
      : { statusCode: 404, data: 'secret response' })
  }
  f.store.set('tk.token', { env: 'develop', base: local + '/api/v1', value: 'stale', backendMode: 'shared220', workbenchCustomer: false })
  f.store.set('tk.user', user)
  const home = f.page('home')
  t.after(() => home.onHide())
  await home.onShow()
  assert.equal(home.data.developerConnection, 'public')
  assert.match(home.data.configError, /小程序接口.*404.*映射/)
  assert.doesNotMatch(home.data.configError, /secret/)
  assert.equal(home.data.shared, true)
  assert.equal(home.data.quoteReady, false)
  assert.deepEqual(dialogs, [])
  home.chooseConnection()
  home.chooseConnection()
  assert.equal(dialogs.length, 1)
  dialogs[0].success({ confirm: false }); dialogs[0].complete()
  assert.equal(f.store.has('tk.devApiOrigin'), false)
  assert.equal(f.calls.length, 1)
  home.chooseConnection()
  dialogs[1].success({ confirm: true }); dialogs[1].complete()
  await home._configTask
  assert.equal(f.store.get('tk.devApiOrigin'), local)
  assert.equal(home.data.developerConnection, 'local')
  assert.equal(home.data.configState, 'ready')
  assert.equal(home.data.sessionState, 'guest')
  assert.equal(home.data.quoteReady, false)
  assert.ok(!f.store.has('tk.token') && !f.store.has('tk.user'))
  home.chooseConnection()
  dialogs[2].success({ confirm: true }); dialogs[2].complete()
  await home._configTask
  assert.equal(f.store.has('tk.devApiOrigin'), false)
  assert.equal(home.data.developerConnection, 'public')
  assert.equal(home.data.configState, 'error')
  assert.deepEqual(f.calls.map(o => o.url), [remote, local, remote].map(origin => origin + '/api/v1/public/config'))
  assert.ok(f.calls.every(o => o.method === 'GET' && !o.header.Authorization && !o.data))
})

test('开发版真机、体验版及正式版禁止切换；真机有残余回环配置时停止请求而不是联网回落', async t => {
  const f = fixture(t)
  const home = f.page('home')
  t.after(() => home.onHide())
  wx.showModal = () => assert.fail('不应显示切换弹窗')
  for (const [env, platform] of [['trial', 'devtools'], ['release', 'devtools'], ['develop', 'ios'], ['develop', 'android']]) {
    wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: env } })
    wx.getDeviceInfo = () => ({ platform })
    await home.onShow()
    assert.equal(home.data.developerConnection, '')
    home.chooseConnection()
    assert.equal(api.switchDeveloperConnection('public'), false)
    home.onHide()
  }
  const before = f.calls.length
  f.store.set('tk.devApiOrigin', 'http://127.0.0.1:18083')
  await home.onShow()
  assert.equal(home.data.configState, 'error')
  assert.equal(f.calls.length, before)
})

test('已登录、确认间登录或隐藏页面时不允许切换代理', async t => {
  const f = fixture(t)
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  const dialogs = []
  wx.showModal = dialog => dialogs.push(dialog)
  const home = f.page('home')
  t.after(() => home.onHide())
  await home.onShow()
  home.chooseConnection()
  api.setToken('fixture', 'shared220')
  dialogs[0].success({ confirm: true }); dialogs[0].complete()
  home.chooseConnection()
  assert.equal(dialogs.length, 1)
  assert.equal(api.switchDeveloperConnection('public'), false)
  assert.equal(api.token(), 'fixture')
  f.app.clearAuth()
  home.chooseConnection()
  home.onHide()
  await home.onShow()
  dialogs[1].success({ confirm: true }); dialogs[1].complete()
  assert.equal(f.store.has('tk.devApiOrigin'), false)
})

test('老公网响应不能替换新的只读配置；域名拦截时停留本机且不泄露响应信息', async t => {
  const f = fixture(t)
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  wx.showModal = dialog => { dialog.success({ confirm: true }); dialog.complete() }
  wx.request = o => f.calls.push(o)
  const home = f.page('home')
  t.after(() => home.onHide())
  const first = home.onShow()
  await new Promise(resolve => setImmediate(resolve))
  home.chooseConnection()
  await new Promise(resolve => setImmediate(resolve))
  f.calls[1].success({ statusCode: 200, data: config })
  await home._configTask
  f.calls[0].success({ statusCode: 200, data: { ...config, readOnly: false, quoteOnlyAvailable: true } })
  await first
  assert.equal(home.data.quoteReady, false)
  assert.equal(f.app.globalData.config.readOnly, true)
  const check = home.retryConfig()
  await new Promise(resolve => setImmediate(resolve))
  f.calls[2].fail({ errMsg: 'request:fail url not in domain list secret' })
  await check
  assert.match(home.data.configError, /未允许访问本机地址/)
  assert.doesNotMatch(home.data.configError, /secret/)
  assert.equal(f.calls.length, 3)
  assert.equal(home.data.developerConnection, 'local')
})

test('共享登录响应必须保留原租户身份，禁止平台角色或独立登录降级', async t => {
  const f = fixture(t)
  await f.app.loadConfig()
  for (const result of [{ ...login, user: { role: 'ADMIN' } },
    { ...login, user: { ...user, principalType: 'PLATFORM_OPERATOR' } },
    { ...login, user: { ...user, tenant: null } }, { ...login, backendMode: undefined },
    { ...login, user: { ...user, workbenchCustomer: 'true' } },
    { ...login, user: { ...user, workbenchCustomer: true, userId: ' ' } }]) {
    assert.throws(() => f.app.setAuth(result), { code: 'INVALID_RESPONSE' })
    assert.equal(api.token(), '')
  }
})

test('没有工作台报价开关时仅查询本人两类记录，不能借用员工报价开关', async t => {
  const f = fixture(t)
  const customer = { ...user, workbenchCustomer: true, roleAssignments: [], enabledFeatures: [], displayName: '工作台用户' }
  f.login = { ...login, user: customer }
  f.config = { ...config, quoteOnlyAvailable: true, readOnly: false }
  const employeeQuotes = '/shared220/admin/quotes?page=0&size=20'
  const personal = '/shared220/admin/workbench/me/'
  const original = wx.request
  wx.request = o => {
    if (!o.url.includes(personal) && !o.url.endsWith('/auth/logout')) return original(o)
    f.calls.push(o)
    o.success({ statusCode: 200, data: { items: [], page: 0, size: 20, totalElements: 0 } })
  }
  const page = f.page('login')
  await page.onLoad()
  page.setData({ agreed: true, username: 'member', password: 'synthetic' })
  await page.accountLogin()
  assert.equal(f.app.globalData.user, customer)
  assert.equal(api.isWorkbenchCustomer(), true)
  const home = f.page('home')
  await home.onShow()
  assert.equal(home.data.quoteReady, false)
  const type = { currentTarget: { dataset: { type: 'CAR' } } }
  home.start(type)
  assert.notEqual(f.navigations.at(-1), '/pages/shared-quote/index')
  home.onHide()
  const me = f.page('me')
  await me.load()
  assert.equal(me.data.user.name, customer.displayName)
  assert.equal(me.data.roleLabel, '个人工作台')
  assert.equal(me.data.canManage, false)
  assert.equal(me.data.canViewCustomers, false)
  const history = f.page('shared-history')
  await history.onLoad()
  assert.equal(history.data.personal, true)
  assert.deepEqual(history.data.tabs.map(entry => entry.id), ['myQuotes', 'myOrders'])
  assert.match(history.data.tabs[1].label, /近90日/)
  await history.selectTab({ currentTarget: { dataset: { id: 'myOrders' } } })
  history.onUnload()
  assert.deepEqual(f.calls.filter(o => o.url.includes('/shared220/')).map(o => o.url.split('/api/v1')[1]),
    [personal + 'quote-records?page=0&size=20', personal + 'orders?page=0&size=20'])
  const count = f.calls.length
  for (const forbidden of [api.get(employeeQuotes), api.get('/shared220/admin/tenant/order-query/records'),
    api.get(personal + 'orders?page=0&size=20&userId=other'), api.post(personal + 'quote-records?page=0&size=20', {}),
    api.post('/shared220/quote-only/other', { idempotencyKey: 'synthetic' })])
    await assert.rejects(forbidden, { code: 'FORBIDDEN' })
  assert.equal(f.calls.length, count)
  await assert.rejects(api.post('/shared220/quote-only/taikang/web-quotes', { idempotencyKey: 'synthetic' }),
    { code: 'QUOTE_DISABLED' })
  assert.equal(f.calls.length, count + 1)
  assert.ok(f.calls.at(-1).url.endsWith('/public/config'))
  await api.post('/auth/logout', {})
  f.app.clearAuth()
  f.app.setAuth(login)
  await assert.rejects(api.get(personal + 'orders?page=0&size=20'), { code: 'FORBIDDEN' })
})

const base = '/shared220/quote-only/taikang/web-quotes'
const uid = n => '12345678-0000-4000-8888-00000000000' + n
const clientUser = { userId: uid(0), tenant: { id: uid(1) }, principalType: 'TENANT_USER',
  workbenchCustomer: true, roleAssignments: [], enabledFeatures: [] }
const personalConfig = { ...config, readOnly: false, quoteOnlyAvailable: true, workbenchQuoteAvailable: true,
  ocrAvailable: true, documentEvidenceAvailable: true }
test('工作台三项报价开关与归档开关逐次检查，不转发其他路径、方法或越权参数', async t => {
  const f = fixture(t)
  const org = uid(2), id = uid(3), draft = base + '/drafts/' + id, image = draft + '/documents/' + uid(4)
  const query = '?organizationId=' + org
  const original = wx.request
  wx.request = o => {
    if (!o.url.includes('/shared220/')) return original(o)
    f.calls.push(o)
    assert.ok(o.url.startsWith(origins.develop + '/api/v1' + base))
    o.success({ statusCode: 200, data: {} })
  }
  f.config = personalConfig
  await f.app.loadConfig()
  f.app.setAuth({ ...login, user: clientUser })
  for (const patch of [{ workbenchQuoteAvailable: 'true' }, { workbenchQuoteAvailable: undefined },
    { workbenchQuoteAvailable: false }, { readOnly: true }, { readOnly: 0 }, { quoteOnlyAvailable: false },
    { quoteOnlyAvailable: 'true' }, { miniContract: 'other' }, { dataSource: 'local-proxy' }]) {
    f.config = { ...personalConfig, ...patch }
    await assert.rejects(api.get(base + '/organizations'))
    await assert.rejects(api.post(base, { idempotencyKey: id }), error => api.quoteWasNotSent(error, id))
  }
  const imageBody = { expectedVersion: 1, imageBase64: 'fixture' }
  for (const patch of [{ ocrAvailable: false }, { documentEvidenceAvailable: false }, { workbenchQuoteAvailable: false }]) {
    f.config = { ...personalConfig, ...patch }
    await assert.rejects(api.post(image, imageBody), error => api.writeWasNotSent(error, image))
    await assert.rejects(api.get(draft + '/documents'))
  }
  f.config = personalConfig
  for (const path of ['/payment', '/proposal', '/retry', '/accounts', '/' + id + '/payment',
    '/organizations?tenant=a', query + '&userId=b', '/drafts/' + id + '/documents/' + org + '/original',
    '/../../admin/quotes', 'other', '/idempotency/bad', '/drafts/' + id + '?org=' + org])
    await assert.rejects(api.get(base + path))
  for (const path of ['/accounts' + query, '/organizations', '/' + id + '/issue', '/drafts', '/' + id])
    await assert.rejects(api.post(base + path, {}))
  await assert.rejects(api.request('DELETE', draft))
  await assert.rejects(api.get('/shared220/admin/quotes?page=0&size=20'))
  assert.ok(f.calls.every(o => o.url.endsWith('/public/config')))
  const paths = [base + '/organizations', base + '/accounts' + query, base + query, base + '/drafts' + query,
    draft, draft + '/documents', base + '/idempotency/' + id, base + '/' + id]
  for (const path of paths) await api.get(path)
  for (const path of [draft, image, base, base + '/' + id + '/coverage']) {
    paths.push(path)
    await api.post(path, path === image ? imageBody : {})
  }
  assert.deepEqual(f.calls.filter(o => !o.url.endsWith('/public/config')).map(o => o.url.split('/api/v1')[1]), paths)
})

test('本人工作台走原泰康报价：自动定位，手选账号，识别后手动采纳，建单与选险分开确认', async t => {
  const f = fixture(t)
  f.login = { ...login, user: clientUser }
  f.config = personalConfig
  const original = wx.request
  const org = uid(2), account = uid(3), id = uid(4)
  const query = '?organizationId=' + org
  const modals = []
  let seq = 0
  wx.getRandomValues = o => o.success({ randomValues: new Uint8Array(16).fill(++seq).buffer })
  wx.showModal = o => { modals.push(o.title); o.success({ confirm: true }) }
  wx.getFileSystemManager = () => ({ readFile: ({ success }) => success({ data: '/9j/AAAA' }) })
  const media = require('../utils/media')
  t.mock.method(media, 'selectSource', async () => 'CHAT')
  t.mock.method(media, 'chooseImages', async () => [{ path: 'offline.jpg' }])
  wx.request = o => {
    if (!o.url.includes('/shared220/')) return original(o)
    f.calls.push(o)
    const path = o.url.split('/api/v1')[1]
    const ok = data => o.success({ statusCode: 200, data })
    if (path === base + '/organizations') return ok([{ id: org, name: '本人工作台' }])
    if (path === base + '/accounts' + query) return ok([
      { id: uid(5), accountCode: '本人泰康账号 · 1' }, { id: account, accountCode: '本人泰康账号 · 2' },
    ])
    if (path === base + query || path === base + '/drafts' + query) return ok([])
    if (path.includes('/documents/')) return ok({ id: path.split('/').at(-1), draftVersion: 2,
      receipt: { status: 'RECOGNIZED', vehicle: { vin: 'VIN_SYNTHETIC' } } })
    if (path.startsWith(base + '/drafts/'))
      return ok({ ...o.data, id: path.split('/').at(-1), version: o.data.expectedVersion + 1 })
    if (path === base) return ok({ id, draftId: o.data.draftId, status: 'WAITING_WEB_COVERAGE',
      mode: 'THIRD_PARTY', version: 4, coverageOptions: [{ kindCode: '102', kindCName: '三者', isSelect: '1',
        recommendedLabel: '200万', amounts: [{ amountCname: '200万', amountEname: '2000000' },
          { amountCname: '300万', amountEname: '3000000' }] }] })
    if (path === base + '/' + id + '/coverage')
      return ok({ id, status: 'QUOTED', mode: 'THIRD_PARTY', version: 5, totalPremium: '123.45' })
    assert.fail('意外路径')
  }
  await f.app.loadConfig()
  f.app.setAuth(f.login)
  const home = f.page('home')
  await home.onShow()
  assert.equal(home.data.quoteReady, true)
  assert.equal(f.navigations.length, 0)
  home.start({ currentTarget: { dataset: { type: 'CAR' } } })
  assert.equal(f.navigations.at(-1), '/pages/shared-quote/index')
  home.onHide()
  const p = f.page('shared-quote')
  t.after(() => p.onUnload())
  await p.onLoad()
  assert.equal(p.data.ready, true)
  assert.equal(p.data.personal, true)
  assert.equal(p.data.org.id, org)
  assert.equal(p.data.account, null)
  await p.prepare()
  assert.match(p.data.error, /请选择泰康报价账号/)
  p.changeAccount({ detail: { value: 1 } })
  p.changeMode({ currentTarget: { dataset: { mode: 'THIRD_PARTY' } } })
  await p.saveDraft()
  await p.recognize()
  assert.equal(p.data.version, 2)
  assert.equal(p.data.form.vin, undefined)
  p.adopt({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(p.data.form.vin, 'VIN_SYNTHETIC')
  await Promise.all([p.prepare(), p.prepare()])
  const prep = f.calls.filter(o => o.url.endsWith(base))
  assert.equal(prep.length, 1)
  assert.equal(prep[0].data.accountId, account)
  assert.equal(prep[0].data.organizationId, org)
  assert.equal(prep[0].data.expectedVehicleRevision, 3)
  assert.equal(prep[0].data.confirmSupplierOriginalOrder, true)
  assert.equal(p.data.choices[0].selected, '')
  await p.submitCoverage()
  assert.equal(modals.length, 2)
  p.chooseCoverage({ currentTarget: { dataset: { index: 0 } }, detail: { value: 1 } })
  await Promise.all([p.submitCoverage(), p.submitCoverage()])
  assert.deepEqual(modals, ['发送 1 张证件？', '确认创建泰康原单？', '确认按原单算费？'])
  const issued = f.calls.filter(o => o.url.endsWith('/coverage'))
  assert.equal(issued.length, 1)
  assert.match(issued[0].data.changes, /驾乘险:否\n三者: 300万/)
  assert.equal(p.data.detail.totalPremium, '¥ 123.45')
  assert.ok(f.calls.every(o => !o.url.includes('/admin/')))
})

test('账号类型变化或旧版无身份标志的凭据须重新登录，不继承原角色', async t => {
  const f = fixture(t)
  await f.app.loadConfig()
  f.app.setAuth(login)
  f.login = { ...login, user: { ...user, workbenchCustomer: true } }
  await assert.rejects(api.get('/auth/me'), { code: 'AUTH_CHANGED' })
  assert.equal(api.token(), '')
  assert.equal(f.app.globalData.user, null)
  f.store.set('tk.token', { env: 'develop', base: origins.develop + '/api/v1', value: 'stale', backendMode: 'shared220' })
  assert.equal(api.token(), '')
})
test('默认共享地址误连单机服务时，不显示微信或演示登录，不发送凭据', async t => {
  const f = fixture(t)
  f.config = { mode: 'demo', allowDemoLogin: true }
  const page = f.page('login')
  await page.onLoad()
  assert.equal(page.data.configError, true)
  assert.equal(page.data.allowDemoLogin, false)
  await assert.rejects(api.beforeWechatLogin(), { code: 'LIVE_CONFIG_UNVERIFIED' })
  await assert.rejects(api.request('POST', '/auth/login', {}, false), { code: 'LIVE_CONFIG_UNVERIFIED' })
  assert.equal(f.calls.length, 1)
  assert.equal(api.token(), '')
})

test('原程序 ProblemDetail 只展示固定中文，兼容代理的 code/message', async t => {
  const f = fixture(t)
  const original = wx.request
  let data
  wx.request = o => o.method === 'GET' ? original(o) : o.success({ statusCode: 401, data })
  const page = f.page('login')
  await page.onLoad()
  page.toggleAgree()
  for (const [body, hint] of [
    [{ errorCode: 'AUTH_INVALID_CREDENTIALS', detail: 'sensitive', message: 'sensitive' }, '用户名或密码不正确'],
    [JSON.stringify({ errorCode: 'AUTH_SESSION_INVALID', detail: 'sensitive' }), '登录状态已失效，请重新登录'],
    [{ errorCode: 'UNRECOGNIZED', detail: 'sensitive' }, '请求未完成，请稍后重试'],
    [{ title: 'sensitive', detail: 'sensitive' }, '请求未完成，请稍后重试'],
    [{ code: 'BFF_LOGIN_FAILED', message: '请重新核对账号' }, '请重新核对账号'],
  ]) {
    data = body
    page.setData({ username: 'test', password: 'synthetic' })
    await page.accountLogin()
    assert.equal(page.data.error, hint)
    assert.equal(page.data.password, '')
    assert.equal(api.token(), '')
  }
})

test('请求层区分同批预检失败、实际 POST 超时和原程序错误，证据绑定每个请求编号', async t => {
  const f = fixture(t)
  api.setToken('fixture', 'shared220')
  const path = '/shared220/quote-only/taikang/web-quotes'
  const send = key => api.post(path, { idempotencyKey: key })
  const failed = await Promise.allSettled([send('one'), send('two')])
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'GET')
  for (const [i, key] of ['one', 'two'].entries()) {
    const { reason } = failed[i]
    assert.equal(reason.code, 'QUOTE_DISABLED')
    assert.equal(api.quoteWasNotSent(reason, key), true)
    assert.equal(api.quoteWasNotSent(reason, 'different'), false)
    assert.equal(api.quoteWasNotSent({ ...reason }, key), false)
  }
  f.config = { ...config, quoteOnlyAvailable: true, readOnly: false }
  const original = wx.request
  wx.request = o => o.method === 'GET' ? original(o) : o.fail({ errMsg: 'timeout' })
  await assert.rejects(send('one'), e => {
    assert.equal(e.code, 'NETWORK_UNKNOWN')
    return !api.quoteWasNotSent(e, 'one')
  })
  wx.request = o => o.method === 'GET' ? original(o) : o.success({ statusCode: 403, data: {
    status: 503, errorCode: 'FORBIDDEN', detail: 'sensitive', fieldErrors: ['sensitive'], notSent: true,
  } })
  await assert.rejects(send('two'), e => {
    assert.equal(e.status, 403)
    assert.equal(e.code, 'FORBIDDEN')
    assert.equal(e.message, '当前账号没有执行此操作的权限')
    assert.doesNotMatch(JSON.stringify(e), /sensitive/)
    return !api.quoteWasNotSent(e, 'two')
  })
})
