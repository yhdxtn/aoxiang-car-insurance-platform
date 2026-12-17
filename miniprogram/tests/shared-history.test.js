const test = require('node:test')
const assert = require('node:assert/strict')

global.Page = (definition) => { global.__sharedHistoryPage = definition }
global.wx = { getStorageSync: () => '', getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }) }
const history = require('../pages/shared-history/index')
const page = global.__sharedHistoryPage
const UUID = '11111111-1111-4111-8111-111111111111'

test('共享历史严格校验分页响应并仅投影报价安全字段', () => {
  const raw = { page: 0, size: 20, totalElements: 1, items: [{
    quoteDraftId: UUID, providerCode: 'TK', status: 'QUOTE_READY', quoteRequestedAt: '2026-12-14T08:00:00Z',
    maskedCustomerName: '不应进入页面', customerName: '不应进入页面', displayFields: { idNumber: 'secret' },
  }] }
  const checked = history.pageResult(raw, 1)
  const rows = history.quoteRows(checked.items)
  assert.deepEqual(rows[0], {
    id: UUID, number: '…111111', channel: '泰康车险', state: '报价成功', time: '2026-12-14 16:00',
  })
  assert.equal(Object.hasOwn(rows[0], 'customerName'), false)
})

test('共享历史拒绝错误分页、错误编号和数组污染', () => {
  assert.throws(() => history.pageResult({ page: 1, size: 20, totalElements: 0, items: [] }, 1), { code: 'INVALID_RESPONSE' })
  assert.throws(() => history.quoteRows([{ quoteDraftId: 'not-an-id' }]), { code: 'INVALID_RESPONSE' })
  assert.throws(() => history.orderRows([null]), { code: 'INVALID_RESPONSE' })
})

test('共享历史只显示原业务编号尾号和渠道状态，不渲染客户或手机号', () => {
  const rows = history.orderRows([{
    recordId: 'MC_TAIKANG:abc-123456', originalBusinessId: 'ORIGINAL-123456',
    platformName: '泰康摩托', insurerName: '泰康在线', businessStage: '报价执行中',
    requestedAt: '2026-12-14T00:00:00Z', customerName: '张三', mobile: '13800000000',
  }])
  assert.deepEqual(rows[0], {
    id: 'ORIGINAL-123456', number: '…123456', channel: '泰康摩托 / 泰康在线', state: '报价执行中',
    time: '2026-12-14 08:00',
  })
  assert.equal(JSON.stringify(rows).includes('张三'), false)
  assert.equal(JSON.stringify(rows).includes('13800000000'), false)
})

test('共享权限仅接受租户报价功能与对应角色', () => {
  const base = { principalType: 'TENANT_USER', enabledFeatures: ['QUOTE_MANAGEMENT'] }
  assert.equal(history.hasQuoteRead({ ...base, roleAssignments: [{ roleCode: 'ADMIN_QUOTE_VIEW', scope: 'ORGANIZATION', organizationUnitId: UUID }] }), true)
  assert.equal(history.hasQuoteRead({ ...base, roleAssignments: [{ roleCode: 'ADMIN_QUOTE_VIEW', scope: 'ORGANIZATION' }] }), false)
  assert.equal(history.hasOrderRead({ ...base, roleAssignments: [{ roleCode: 'ADMIN_QUOTE_VIEW', scope: 'ORGANIZATION', organizationUnitId: UUID }] }), false)
  assert.equal(history.hasOrderRead({ ...base, roleAssignments: [{ roleCode: 'ADMIN_QUOTE_OPERATE', scope: 'TENANT' }] }), true)
})

const api = require('../utils/api')
const ME = '/auth/me'
const QUOTES = '/shared220/admin/quotes?page=0&size=20'
const ORDERS = '/shared220/admin/tenant/order-query/records?page=0&size=20'
const user = {
  principalType: 'TENANT_USER', userId: UUID, tenant: { id: UUID }, displayName: '历史用户',
  enabledFeatures: ['QUOTE_MANAGEMENT'], roleAssignments: [{ roleCode: 'ADMIN_QUOTE_VIEW', scope: 'TENANT' }],
}
const result = (items, extra = {}) => ({ items, page: 0, size: 20, totalElements: items.length, ...extra })
const tab = id => ({ currentTarget: { dataset: { id } } })
const quote = { quoteDraftId: UUID, providerCode: 'TK', status: 'QUOTED' }
const order = { originalBusinessId: 'MC-000001', platformCode: 'MC_DADI', businessStage: 'PENDING' }
function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
function fixture(t) {
  const calls = [], app = { globalData: {} }
  const f = { token: 'first', calls, app, replies: {
    [ME]: user, [QUOTES]: result([quote]), [ORDERS]: result([order]),
  } }
  global.getApp = () => app
  t.mock.method(api, 'token', () => f.token)
  t.mock.method(api, 'isShared', () => !!f.token)
  t.mock.method(api, 'onAuthChange', (listener) => {
    f.observer = listener
    return () => { f.observer = null }
  })
  t.mock.method(api, 'get', async path => {
    calls.push(path)
    if (!(path in f.replies)) throw new Error('未知请求')
    return f.replies[path]
  })
  f.p = { ...page, data: structuredClone(page.data), setData(v) { Object.assign(this.data, v) } }
  return f
}

test('工作台用户仅按本人路径分页，忽略意外附带的员工角色，不上传身份、不展示完整业务号', async t => {
  const { p, calls, replies } = fixture(t)
  const own = '/shared220/admin/workbench/me/'
  const quotes = own + 'quote-records?page=0&size=20'
  const orders = own + 'orders?page=0&size=20'
  const next = quotes.replace('page=0', 'page=1')
  replies[ME] = { ...user, workbenchCustomer: true }
  assert.equal(history.hasQuoteRead(replies[ME]), false)
  assert.equal(history.hasOrderRead(replies[ME]), false)
  const row = { sourceId: UUID, revision: 0, status: 'QUOTED', occurredAt: '2026-12-12T00:00:00Z',
    serviceCode: 'TK', insurerCode: 'TAIKANG', insurerName: '泰康', phone: '不应进入页面' }
  replies[quotes] = result([row], { totalElements: 2 })
  replies[next] = result([{ ...row, revision: 2 }], { page: 1, totalElements: 2 })
  replies[orders] = result([{ ...row, status: 'ISSUED' }])
  await p.onLoad()
  assert.equal(p.data.items[0].state, '报价成功')
  assert.equal(p.data.items[0].number, '…111111')
  await p.selectTab(tab('quotes'))
  await p.more()
  assert.equal(p.data.items.length, 2)
  assert.ok(!JSON.stringify(p.data).includes(UUID))
  await p.selectTab(tab('myOrders'))
  assert.equal(p.data.items[0].state, '已出单')
  assert.doesNotMatch(JSON.stringify(p.data), /不应进入页面/)
  assert.deepEqual(calls, [ME, quotes, next, orders])
  for (const change of [{ sourceId: 'wrong' }, { occurredAt: 'private' }, { revision: -1 }, { status: 'FAILED' }])
    assert.throws(() => history.personalRows([{ ...row, ...change }], 1), { code: 'INVALID_RESPONSE' })
})

test('工作台本人记录接口未开通不能回退员工记录', async t => {
  const { p, calls, replies } = fixture(t)
  const own = '/shared220/admin/workbench/me/quote-records?page=0&size=20'
  replies[ME] = { ...user, workbenchCustomer: true, roleAssignments: [], enabledFeatures: [] }
  replies[own] = Promise.reject(Object.assign(new Error('private'), { status: 404 }))
  await p.onLoad()
  assert.deepEqual(calls, [ME, own])
  assert.deepEqual(p.data.items, [])
  assert.doesNotMatch(p.data.error, /private/)
})

test('快速从报价切到摩托再切回：不阻塞新请求，旧响应与旧错误不覆盖当前列表或提前结束加载', async t => {
  const { p, calls, replies } = fixture(t)
  const first = deferred(), second = deferred(), third = deferred()
  replies[QUOTES] = first.promise
  replies[ORDERS] = second.promise
  const open = p.onLoad()
  p.onShow()
  await Promise.resolve()
  const orders = p.selectTab(tab('orders'))
  replies[QUOTES] = third.promise
  const quotes = p.selectTab(tab('quotes'))
  assert.deepEqual(calls, [ME, QUOTES, ORDERS, QUOTES])
  first.resolve(result([{ ...quote, status: 'FAILED' }]))
  await open
  assert.deepEqual(p.data.items, [])
  assert.equal(p.data.loading, true)
  third.resolve(result([quote]))
  await quotes
  second.reject(Object.assign(new Error('旧页请求失败'), { status: 403 }))
  await orders
  assert.equal(p.data.items[0].state, '报价成功')
  assert.equal(p.data.error, '')
  assert.equal(p.data.loading, false)
})

test('摩托平台按编码显示名称，部分数据警告不泄漏原文，翻页保留、成功重试清除', async t => {
  const { p, replies, calls } = fixture(t)
  const warning = { sourceWarnings: ['不应展示的服务内部详情'] }
  replies[ORDERS] = result([order], { ...warning, totalElements: 2 })
  await p.onLoad()
  assert.equal(p.data.tabs.find(entry => entry.id === 'orders').label, '摩托单据')
  await p.selectTab(tab('orders'))
  assert.equal(p.data.partial, true)
  assert.equal(p.data.items[0].channel, '大地摩托')
  assert.doesNotMatch(JSON.stringify(p.data), /内部详情/)
  const next = ORDERS.replace('page=0', 'page=1')
  replies[next] = result([{ recordId: 'MC-000002', platformCode: 'MC_SUNSHINE' }], { page: 1, totalElements: 2 })
  await Promise.all([p.more(), p.more()])
  assert.equal(calls.filter(path => path === next).length, 1)
  assert.equal(p.data.items[1].channel, '阳光摩托')
  assert.equal(p.data.partial, true)
  replies[ORDERS] = result([], warning)
  await p.refresh()
  assert.equal(p.data.partial, true)
  assert.deepEqual(p.data.items, [])
  replies[ORDERS] = result([order], { sourceWarnings: [] })
  await p.refresh()
  assert.deepEqual(calls.slice(-2), [ME, ORDERS])
  assert.equal(p.data.partial, false)
  assert.equal(p.data.page, 1)
  assert.throws(() => history.pageResult(result([], { sourceWarnings: 'bad' }), 1), { code: 'INVALID_RESPONSE' })
})

test('退出和换号立即清除姓名、记录、分页和部分数据提示，旧请求不得恢复记录', async t => {
  const f = fixture(t)
  for (const replacement of ['', 'second']) {
    f.token = 'first'
    const p = { ...page, data: structuredClone(page.data), setData: f.p.setData }
    const next = deferred()
    f.replies[ORDERS] = result([order], { totalElements: 2, sourceWarnings: ['PARTIAL'] })
    f.replies[ORDERS.replace('page=0', 'page=1')] = next.promise
    await p.onLoad()
    await p.selectTab(tab('orders'))
    const more = p.more()
    assert.equal(p.data.items.length, 1)
    f.token = replacement
    f.observer()
    assert.equal(f.observer, null)
    assert.deepEqual({ ...p.data, error: '' }, page.data)
    next.resolve(result([{ recordId: 'MC-000002' }], { page: 1, totalElements: 2 }))
    await more
    assert.deepEqual({ ...p.data, error: '' }, page.data)
    assert.match(p.data.error, /登录/)
  }
})

test('从后台返回重验权限：租户降为组织不再查摩托，移除功能后不再读列表', async t => {
  const { p, calls, replies } = fixture(t)
  await p.onLoad()
  await p.selectTab(tab('orders'))
  p.onHide()
  assert.deepEqual(p.data, page.data)
  replies[ME] = { ...user, roleAssignments: [{ scope: 'ORGANIZATION', organizationUnitId: UUID, roleCode: 'ADMIN_QUOTE_VIEW' }] }
  await p.onShow()
  assert.deepEqual(calls.slice(-2), [ME, QUOTES])
  assert.deepEqual(p.data.tabs.map(entry => entry.id), ['quotes'])
  await p.selectTab(tab('orders'))
  assert.equal(calls.filter(path => path === ORDERS).length, 1)
  p.onHide()
  replies[ME] = { ...user, enabledFeatures: [] }
  await p.onShow()
  assert.equal(calls.at(-1), ME)
  assert.deepEqual(p.data.tabs, [])
  assert.deepEqual(p.data.items, [])
  assert.equal(p.data.loading, false)
})

test('翻页被拒立即移除已载入的第一页，不回显上游错误详情', async t => {
  const f = fixture(t)
  for (const status of [403, 401]) {
    const p = { ...page, data: structuredClone(page.data), setData: f.p.setData }
    f.replies[QUOTES] = result([quote], { totalElements: 2 })
    await p.onLoad()
    assert.equal(p.data.items.length, 1)
    f.replies[QUOTES.replace('page=0', 'page=1')] = Promise.reject(Object.assign(new Error('服务内部错误信息'), { status }))
    await p.more()
    assert.deepEqual(p.data.items, [])
    assert.equal(p.data.total, 0)
    assert.equal(p.data.userName, '')
    assert.deepEqual(p.data.tabs, [])
    assert.doesNotMatch(p.data.error, /内部错误/)
    assert.equal(p.data.retryable, status === 403)
    p.onUnload()
  }
})

test('旧身份请求晚到不能恢复被撤回的权限，卸载后移除订阅且不再写页面', async t => {
  const f = fixture(t)
  const { p, app, calls, replies } = f
  const first = deferred(), last = deferred()
  replies[ME] = first.promise
  const open = p.onLoad()
  p.onHide()
  replies[ME] = { ...user, roleAssignments: [] }
  await p.onShow()
  first.resolve(user)
  await open
  assert.deepEqual(p.data.tabs, [])
  assert.deepEqual(app.globalData.user.roleAssignments, [])
  replies[ME] = last.promise
  const refresh = p.refresh()
  p.onUnload()
  const before = structuredClone(p.data)
  assert.equal(f.observer, null)
  last.resolve(user)
  await refresh
  assert.deepEqual(p.data, before)
  assert.deepEqual(calls, [ME, ME, ME])
})
