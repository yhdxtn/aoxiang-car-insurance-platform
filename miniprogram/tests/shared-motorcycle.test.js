// Full App/Page + wx transport tests; all carrier facts are synthetic.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const api = require('../utils/api')
const bike = require('../utils/shared-motorcycle')
const { BASE } = bike
const { validId } = require('../utils/shared-quote')
const uid = n => 'abcd1234-0000-4000-8888-00000000000' + n
const owner = { userId: uid(0), tenant: { id: uid(1) }, principalType: 'TENANT_USER',
  workbenchCustomer: true, roleAssignments: [], enabledFeatures: [] }
const config = { backendMode: 'shared220', miniContract: 'shared220-v1', mode: 'live',
  allowDemoLogin: false, dataSource: 'insurance-platform', readOnly: false, quoteOnlyAvailable: true,
  workbenchMotorcycleQuoteAvailable: true, workbenchQuoteAvailable: false }
const id = uid(2), account = uid(3), route = BASE + '/' + id
const draft = { id, version: 0, status: 'PREPARING' }
const waiting = { id, version: 1, status: 'WAITING_WEB_COVERAGE' }
const quoting = { id, version: 2, status: 'QUOTING' }
const result = { id, version: 3, status: 'QUOTED', compulsoryPremium: '117.25', vehicleTax: '19.17',
  totalPremium: '136.42', insurerQuoteReference: 'TK-SYNTHETIC' }
const form = {
  licenseNo: 'TEST-PLATE', vin: 'TEST-VIN', engineNo: 'TEST-ENGINE', modelName: '完整型号测试',
  registrationDate: '2025-01-02', issueDate: '2025-02-01', seatCount: '2', address: '合成样例村',
  name: '测试车主', idNumber: 'TEST-ID', phone: '13000000000', curingQuality: '125', powerKw: '8.7',
}
const event = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } })
const command = (p, value) => p.chooseCommand({ currentTarget: { dataset: { command: value } } })
const click = (p, type = 'MOTORCYCLE') => p.start({ currentTarget: { dataset: { type } } })
function fill(p, amount = '120') {
  for (const [field, value] of Object.entries(form)) p.input(event(field, value))
  p.changeAccount({ detail: { value: '1' } })
  p.changeColor({ detail: { value: '8' } })
  command(p, amount)
}
function fixture(t) {
  const f = { config, user: owner, dialogs: [], navigate: [], store: new Map(), calls: [], replies: {
    ['GET ' + BASE + '/accounts']: [
      { id: uid(4), accountCode: '样例 1', configurationState: 'READY', loginStatus: 'ONLINE' },
      { id: account, accountCode: '样例 2', configurationState: 'READY', loginStatus: 'LOGIN_REQUIRED' },
    ],
    ['POST ' + BASE]: draft, ['GET ' + route]: waiting, ['POST ' + route + '/coverage']: quoting,
  } }
  let seq = 0
  const load = file => { delete require.cache[require.resolve(file)]; require(file) }
  global.App = app => { f.app = app }
  global.getApp = () => f.app
  global.Page = page => { f.page = { ...page, setData(change) { Object.assign(this.data, change) } } }
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getDeviceInfo: () => ({ platform: 'devtools' }),
    setStorageSync: (key, value) => f.store.set(key, structuredClone(value)),
    getStorageSync: key => structuredClone(f.store.get(key)), removeStorageSync: key => f.store.delete(key),
    getRandomValues: ({ success }) => success({ randomValues: new Uint8Array(16).fill(++seq).buffer }),
    showModal(dialog) { f.dialogs.push(dialog); dialog.success({ confirm: f.confirm !== false }) },
    navigateTo({ url }) { f.navigate.push(url) }, showToast() {},
    request(opts) {
      const path = opts.url.split('/api/v1')[1]
      f.calls.push({ path, method: opts.method, body: opts.data })
      const ok = data => opts.success({ statusCode: 200, data })
      if (path === '/public/config') return ok(f.config)
      if (path === '/auth/me') return ok(f.user)
      const reply = f.replies[opts.method + ' ' + path]
      if (typeof reply === 'function') return reply(opts)
      if (reply) return ok(reply)
      opts.fail({ errMsg: 'request:fail timeout' })
    },
  }
  load('../app')
  f.pages = []
  f.open = async (page = 'shared-motorcycle') => {
    load('../pages/' + page + '/index')
    f.pages.push(f.page)
    if (page === 'home') await f.page.onShow()
    else await f.page.onLoad()
    return f.page
  }
  f.writes = () => f.calls.filter(c => c.method === 'POST')
  f.business = () => f.calls.filter(c => c.path.startsWith('/shared220/'))
  f.marker = () => [...f.store].find(([k]) => k.startsWith('tk.shared.workbench.motorcycle:'))?.[1]
  api.setToken('synthetic-session', 'shared220', true)
  t.after(() => {
    for (const p of f.pages) p.onUnload()
    api.retireReleaseProbes()
    for (const key of ['App', 'Page', 'wx', 'getApp']) delete global[key]
  })
  return f
}

test('本人摩托与普通车单独开关；先显式手选工号、指令、人工核对，再按原单二次确认算费', async t => {
  const f = fixture(t)
  const home = await f.open('home')
  assert.equal(home.data.motorcycleReady, true)
  assert.equal(home.data.quoteReady, false)
  click(home, 'CAR')
  click(home, 'TRUCK')
  click(home)
  assert.deepEqual(f.navigate, ['/pages/shared-motorcycle/index'])
  home.onHide()
  const p = await f.open()
  assert.deepEqual(f.business().map(c => c.path), [BASE + '/accounts'])
  assert.equal(p.data.account, null)
  assert.equal(p.data.form.commandTotal, undefined)
  await p.prepare()
  assert.match(p.data.error, /选择本人/)
  fill(p, '999')
  await p.prepare()
  assert.match(p.data.error, /选择原报价指令/)
  assert.equal(f.dialogs.length, 0)
  command(p, '120')
  f.confirm = false
  await p.prepare()
  assert.equal(f.writes().length, 0)
  assert.equal(f.marker(), undefined)
  f.confirm = true
  await Promise.all([p.prepare(), p.prepare()])
  assert.equal(f.writes().length, 1)
  const prepare = f.writes()[0], key = prepare.body.idempotencyKey
  assert.equal(prepare.path, BASE)
  assert.ok(validId(key))
  assert.deepEqual(prepare.body, { accountId: account, idempotencyKey: key, confirmed: true,
    confirmSupplierOriginalOrder: true, fields: { ...form, vehicleType: '普通二轮摩托车', commandTotal: '120', colorCode: '008' } })
  assert.deepEqual(p.data.form, {})
  assert.deepEqual(f.marker(), { key, ...draft })
  assert.equal(p.data.detail.status, 'PREPARING')
  await p.submitCoverage()
  await p.independent()
  assert.equal(f.dialogs.length, 2)
  await p.refresh()
  assert.equal(p.data.waiting, true)
  f.confirm = false
  await p.submitCoverage()
  assert.equal(f.writes().length, 1)
  assert.equal(f.marker().selectionKey, undefined)
  f.confirm = true
  await Promise.all([p.submitCoverage(), p.submitCoverage()])
  assert.equal(p.data.detail.status, 'QUOTING')
  const selection = f.writes()[1], selectionKey = selection.body.idempotencyKey
  assert.ok(validId(selectionKey))
  assert.notEqual(key, selectionKey)
  assert.equal(selection.path, route + '/coverage')
  assert.deepEqual(selection.body, { idempotencyKey: selectionKey, expectedVersion: 1, confirmed: true })
  assert.deepEqual(f.dialogs.map(d => d.confirmText), ['确认建单', '确认建单', '确认报价', '确认报价'])
  assert.match(f.dialogs[3].content, /只报交强险.*实际回执/)
  f.replies['GET ' + route] = result
  await p.refresh()
  assert.equal(p.data.detail.totalPremium, '¥ 136.42')
  assert.equal(p.data.detail.compulsoryPremium, '¥ 117.25')
  assert.equal(p.data.detail.vehicleTax, '¥ 19.17')
  assert.equal(p.data.detail.insurerQuoteReference, result.insurerQuoteReference)
  assert.doesNotMatch(JSON.stringify(f.marker()), /TEST-|合成|测试|130000|synthetic|TK-|136\.42|样例/)
  assert.deepEqual(f.business().map(c => c.method + ' ' + c.path), [
    'GET ' + BASE + '/accounts', 'POST ' + BASE, 'GET ' + route, 'POST ' + route + '/coverage', 'GET ' + route,
  ])
  await p.independent()
  assert.deepEqual(p.data.form, {})
  assert.equal(p.data.account, null)
  assert.equal(f.marker().id, id)
  fill(p, '156')
  f.replies['POST ' + BASE] = { ...draft, id: uid(6) }
  await p.prepare()
  assert.notEqual(f.marker().key, key)
  assert.equal(f.writes().at(-1).body.fields.commandTotal, '156')
  assert.equal(f.marker().id, uid(6))
})

test('身份、来源、契约、只读及报价权限逐次预检，员工与本机代理不可用', async t => {
  const f = fixture(t)
  for (const patch of [{ readOnly: true }, { readOnly: 0 }, { quoteOnlyAvailable: false },
    { workbenchMotorcycleQuoteAvailable: 'true' }, { workbenchMotorcycleQuoteAvailable: false, workbenchQuoteAvailable: true },
    { miniContract: 'other' }, { dataSource: 'local-proxy' }, { mode: 'demo' }]) {
    f.config = { ...config, ...patch }
    const home = await f.open('home')
    assert.equal(home.data.motorcycleReady, false)
    click(home)
    home.onHide()
    const p = await f.open()
    assert.equal(p.data.ready, false)
    await assert.rejects(api.get(BASE + '/accounts'))
    p.onUnload()
  }
  assert.deepEqual(f.navigate, [])
  f.config = config
  f.user = { ...owner, roleAssignments: [{ roleCode: 'ADMIN_QUOTE_OPERATE' }] }
  assert.equal((await f.open()).data.ready, false)
  api.setToken('staff-session', 'shared220', false)
  assert.equal((await f.open()).data.ready, false)
  await assert.rejects(api.get(BASE + '/accounts'), { code: 'FORBIDDEN' })
  for (const origin of ['http://127.0.0.1:18083', 'https://localhost:18080']) {
    f.store.set('tk.devApiOrigin', origin)
    api.setToken('local-session', 'shared220', true)
    assert.equal((await f.open()).data.ready, false)
    await assert.rejects(api.get(route), { code: 'FORBIDDEN' })
  }
  assert.equal(f.business().length, 0)
})

test('只允许约定的五种同源请求，不提交额外身份、险种、图片或投保支付参数', async t => {
  const f = fixture(t)
  for (const suffix of ['', '/', '/accounts?userId=' + uid(4), '/idempotency/bad', '/' + id + '/coverage',
    '/' + id + '/issue', '/' + id + '/retry', '/proposal', '/payment', '/documents', '/../../admin/quotes'])
    await assert.rejects(api.get(BASE + suffix))
  for (const suffix of ['/accounts', '/' + id, '/idempotency/' + id, '/' + id + '/payment', '/' + id + '/coverage?retry=1'])
    await assert.rejects(api.post(BASE + suffix, {}))
  await assert.rejects(api.put(route, {}))
  await assert.rejects(api.request('GET', route, { user: uid(4) }))
  const data = { confirmed: true, idempotencyKey: uid(5), accountId: account, confirmSupplierOriginalOrder: true,
    fields: { ...form, commandTotal: '120', vehicleType: '普通二轮摩托车' } }
  for (const patch of [{ userId: uid(0) }, { confirmed: false }, { confirmSupplierOriginalOrder: 'true' },
    { fields: { ...data.fields, commandTotal: '400' } }, { fields: { ...data.fields, vehicleType: '轻便二轮摩托车' } },
    { fields: { ...data.fields, vehicleTax: '0' } }, { fields: { ...data.fields, powerKw: 8 } }])
    await assert.rejects(api.post(BASE, { ...data, ...patch }))
  for (const patch of [{ confirmed: false }, { expectedVersion: 2 }, { expectedVersion: '1' },
    { changes: '额外产品' }, { imageBase64: 'test' }])
    await assert.rejects(api.post(route + '/coverage', { confirmed: true, expectedVersion: 1, idempotencyKey: id, ...patch }))
  assert.deepEqual(f.business(), [])
})

test('手机号、初登及发证日期独立核对；可选数据不填不造值，指令不能充作回执金额', () => {
  const { curingQuality, powerKw, ...required } = form
  const sample = { ...required, commandTotal: '156' }
  assert.deepEqual(bike.snapshot(sample), { ...sample, vehicleType: '普通二轮摩托车' })
  for (const key of Object.keys(sample)) assert.throws(() => bike.snapshot({ ...sample, [key]: ' ' }))
  for (const patch of [{ phone: '123' }, { seatCount: '100' }, { colorCode: '100' }, { issueDate: '2025-02-29' },
    { commandTotal: 120 }, { powerKw: '-1' }, { curingQuality: '0' }])
    assert.throws(() => bike.snapshot({ ...sample, ...patch }))
  assert.equal(bike.receipt({ ...result, totalPremium: undefined }).totalPremium, '未提供')
  assert.throws(() => bike.receipt({ ...result, totalPremium: '136.41' }))
  assert.throws(() => bike.receipt({ ...result, vehicleTax: '-1' }))
  assert.throws(() => bike.receipt({ ...waiting, version: 2 }))
  assert.throws(() => bike.receipt({ ...waiting, status: 'UNDERWRITING' }))
  assert.equal(bike.receipt({ ...result, taxExempt: false, vehicleTax: '0.00', totalPremium: '117.25' }).vehicleTax, '¥ 0.00')
  assert.equal(bike.receipt({ ...draft, totalPremium: '156' }).totalPremium, undefined)
})

test('建单超时重进只查原键；旧等待回执不解锁算费超时；未知单只查，不换键', async t => {
  const f = fixture(t)
  delete f.replies['POST ' + BASE]
  const p = await f.open()
  fill(p)
  await p.prepare()
  const key = f.writes()[0].body.idempotencyKey
  assert.deepEqual(f.marker(), { key })
  assert.equal(p.data.pending, true)
  assert.deepEqual(p.data.form, {})
  await p.prepare()
  p.onUnload()
  const byKey = BASE + '/idempotency/' + key
  f.replies['GET ' + byKey] = o => o.success({ statusCode: 404, data: { message: 'unexpected sensitive message' } })
  const q = await f.open()
  assert.equal(q.data.pending, true)
  assert.doesNotMatch(q.data.error, /sensitive/)
  assert.equal(f.business().at(-1).path, byKey)
  f.replies['GET ' + byKey] = waiting
  await q.refresh()
  assert.equal(q.data.waiting, true)
  delete f.replies['POST ' + route + '/coverage']
  await q.submitCoverage()
  assert.equal(q.data.pending, true)
  q.onUnload()
  const r = await f.open()
  assert.equal(r.data.pending, true)
  assert.equal(r.data.waiting, false)
  await r.submitCoverage()
  f.replies['GET ' + route] = { ...result, id: uid(6) }
  await r.refresh()
  assert.equal(r.data.pending, true)
  f.replies['GET ' + route] = { id, version: 3, status: 'OUTCOME_UNKNOWN' }
  await r.refresh()
  assert.equal(r.data.detail.status, 'OUTCOME_UNKNOWN')
  f.replies['GET ' + route] = waiting
  await r.refresh()
  assert.equal(r.data.detail.status, 'OUTCOME_UNKNOWN')
  await r.independent()
  await r.submitCoverage()
  await r.prepare()
  assert.equal(f.dialogs.length, 2)
  assert.equal(f.writes().length, 2)
  assert.equal(f.business().filter(c => c.path === byKey).length, 2)
  assert.equal(f.business().filter(c => c.path === BASE + '/accounts').length, 1)
  assert.ok(f.business().slice(-4).every(c => c.path === route && c.method === 'GET'))
})

test('预检拦截可重新核对，确认弹窗中切源或换人不发送；不读取其他人的挂起编号', async t => {
  const f = fixture(t)
  const p = await f.open()
  fill(p)
  f.config = { ...config, workbenchMotorcycleQuoteAvailable: false }
  await p.prepare()
  assert.equal(f.marker(), undefined)
  assert.equal(p.data.pending, false)
  assert.equal(f.writes().length, 0)
  f.config = config
  const showModal = wx.showModal
  wx.showModal = o => { f.store.set('tk.devApiOrigin', 'http://127.0.0.1:18083'); o.success({ confirm: true }) }
  await p.prepare()
  assert.equal(p.data.ready, false)
  assert.equal(f.writes().length, 0)
  f.store.delete('tk.devApiOrigin')
  wx.showModal = showModal
  const q = await f.open()
  fill(q)
  await q.prepare()
  await q.refresh()
  wx.showModal = o => { api.setToken('new-session', 'shared220', true); o.success({ confirm: true }) }
  await q.submitCoverage()
  assert.equal(q.data.ready, false)
  assert.equal(q.data.detail, null)
  assert.equal(f.writes().length, 1)
  f.user = { ...owner, userId: uid(8) }
  const r = await f.open()
  assert.equal(r.data.detail, null)
  assert.equal(f.business().at(-1).path, BASE + '/accounts')
})

test('重复窗口只提交一次；撤权与额度不足不改原单，冲突后先重读', async t => {
  const f = fixture(t)
  const p = await f.open(), q = await f.open()
  fill(p); fill(q)
  await Promise.all([p.prepare(), q.prepare()])
  assert.equal(f.writes().length, 1)
  await p.refresh()
  const failed = statusCode => o => o.success({ statusCode, data: { message: 'sensitive data' } })
  f.replies['POST ' + route + '/coverage'] = failed(403)
  await p.submitCoverage()
  assert.doesNotMatch(p.data.error, /sensitive/)
  assert.equal(f.marker().selectionKey, undefined)
  f.replies['POST ' + route + '/coverage'] = failed(409)
  await p.submitCoverage()
  assert.equal(p.data.waiting, false)
  await p.submitCoverage()
  assert.equal(f.writes().length, 3)
  await p.refresh()
  assert.equal(p.data.waiting, true)
  assert.equal(f.marker().id, id)
})
