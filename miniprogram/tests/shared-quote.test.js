const test = require('node:test')
const assert = require('node:assert/strict')
const api = require('../utils/api')
const transportPost = api.post
const media = require('../utils/media')
const quote = require('../utils/shared-quote')
const { BASE, catalog, coverageText } = quote
let definition
global.Page = page => { definition = page }
require('../pages/shared-quote/index')

const uid = n => '12345678-0000-4000-8888-00000000000' + n
const tenant = uid(1), org = uid(2), account = uid(3), id = uid(4)
const conf = { backendMode: 'shared220', miniContract: 'shared220-v1', mode: 'live',
  readOnly: false, allowDemoLogin: false, quoteOnlyAvailable: true, dataSource: 'insurance-platform' }
const person = {
  userId: uid(0), tenant: { id: tenant }, principalType: 'TENANT_USER', enabledFeatures: ['QUOTE_MANAGEMENT'],
  roleAssignments: ['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE'].map(roleCode => ({ scope: 'TENANT', roleCode })),
}
const receipt = { id, version: 2, status: 'WAITING_WEB_COVERAGE', mode: 'COMPULSORY' }
const dataEvent = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } })
function fixture() {
  const storage = new Map(), calls = [], modals = []
  const replies = { '/auth/me': person, [BASE + '/organizations']: [{ id: org, name: '测试组织' }],
    [BASE + '/accounts?organizationId=' + org]: [{ id: account, accountCode: '测试账号' }],
    [BASE + '?organizationId=' + org]: [], [BASE + '/drafts?organizationId=' + org]: [] }
  let seq = 0
  global.wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    showModal: ({ success, title }) => { modals.push(title); success({ confirm: true }) },
    getRandomValues: ({ success }) => success({ randomValues: new Uint8Array(16).fill(++seq).buffer }),
  }
  global.getApp = () => ({ loadConfig: async () => conf })
  api.token = () => 'offline'
  api.isShared = () => true
  api.isWorkbenchCustomer = () => false
  api.targetKey = () => 'dev'
  api.get = async path => {
    calls.push({ method: 'GET', path })
    if (path in replies) return replies[path]
    throw Object.assign(new Error('未查到'), { status: 404 })
  }
  api.post = async (path, body) => {
    calls.push({ method: 'POST', path, body })
    if (path.startsWith(BASE + '/drafts/') && !path.includes('/documents/'))
      return { ...body, id: path.split('/').at(-1), version: body.expectedVersion + 1 }
    if (path in replies) return replies[path]
    throw Object.assign(new Error('网络中断'), { code: 'NETWORK_UNKNOWN' })
  }
  const open = async (options = {}) => {
    const p = { ...definition, data: structuredClone(definition.data), setData(v) { Object.assign(this.data, v) } }
    await p.onLoad(options)
    return p
  }
  return { open, storage, calls, replies, modals }
}

test('未开放的服务与缺少报价能力的身份不读取组织或写入', async () => {
  const f = fixture()
  f.replies['/auth/me'] = { ...person, roleAssignments: [] }
  assert.equal((await f.open()).data.ready, false)
  assert.deepEqual(f.calls.map(c => c.path), ['/auth/me'])
  global.getApp = () => ({ loadConfig: async () => ({ ...conf, quoteOnlyAvailable: false }) })
  assert.equal((await f.open()).data.ready, false)
  assert.equal(f.calls.length, 1)
})

test('工作台身份即使意外附带报价角色也不得查询员工组织或报价', async () => {
  const f = fixture()
  api.isWorkbenchCustomer = () => true
  global.getApp = () => ({ loadConfig: async () => ({ ...conf, workbenchQuoteAvailable: true }) })
  f.replies['/auth/me'] = { ...person, workbenchCustomer: true }
  assert.equal((await f.open()).data.ready, false)
  assert.deepEqual(f.calls.map(c => c.path), ['/auth/me'])
})

function personalFixture() {
  const f = fixture()
  api.isWorkbenchCustomer = () => true
  global.getApp = () => ({ loadConfig: async () => ({ ...conf, workbenchQuoteAvailable: true }) })
  f.replies['/auth/me'] = { ...person, workbenchCustomer: true, roleAssignments: undefined, enabledFeatures: [] }
  return f
}

test('本人工作台必须唯一，报价账号标识不能重复；不能沿用员工未决原单', async () => {
  for (const rows of [[], [{ id: org, name: ' ' }], [{ id: org, name: '本人' }, { id: uid(5), name: '其他' }]]) {
    const f = personalFixture()
    f.replies[BASE + '/organizations'] = rows
    const p = await f.open()
    assert.equal(p.data.ready, false)
    assert.match(p.data.error, /本人报价工作台/)
    assert.deepEqual(f.calls.map(c => c.path), ['/auth/me', BASE + '/organizations'])
    p.onUnload()
  }
  const f = personalFixture()
  const old = ['tk.shared.quote', 'dev', tenant, person.userId].join(':')
  f.storage.set(old, { key: uid(7), draftId: uid(6) })
  const p = await f.open()
  assert.equal(p.data.ready, true)
  assert.equal(p.data.pending, false)
  assert.notEqual(p._marker, old)
  assert.ok(f.calls.every(c => !c.path.includes('/idempotency/')))
  p.onUnload()
  f.replies[BASE + '/accounts?organizationId=' + org] = [
    { id: account, accountCode: '本人账号' }, { id: uid(6), accountCode: '本人账号' }]
  const q = await f.open()
  assert.equal(q.data.ready, false)
  assert.match(q.data.error, /重复/)
  q.onUnload()
})

test('本人单交确认时切源或身份变化不建单；未明确确认时不产生外部动作', async () => {
  for (const action of ['cancel', 'switchTarget', 'switchIdentity']) {
    const f = personalFixture()
    const p = await f.open()
    p.input(dataEvent('vin', 'SYNTHETIC_VIN'))
    p.changeAccount({ detail: { value: 0 } })
    await p.saveDraft()
    wx.showModal = ({ success }) => {
      if (action === 'switchTarget') api.targetKey = () => 'other'
      if (action === 'switchIdentity') api.isWorkbenchCustomer = () => false
      success({ confirm: action !== 'cancel' })
    }
    await p.prepare()
    assert.ok(f.calls.every(c => c.path !== BASE))
    assert.equal(f.storage.size, 0)
    assert.equal(p.data.ready, action === 'cancel')
    p.onUnload()
  }
})

test('建单超时：只持久化编号，刷新及重开只查原键，资料不匹配不解锁', async () => {
  const { open, storage, calls, replies, modals } = fixture()
  const p = await open()
  p.input(dataEvent('vin', 'VIN_SYNTHETIC'))
  p.changeAccount({ detail: { value: 0 } })
  await p.saveDraft()
  assert.equal(calls.filter(c => c.method === 'POST').length, 1)
  await Promise.all([p.prepare(), p.prepare()])
  const { body } = calls.find(c => c.path === BASE)
  assert.equal(body.expectedVehicleRevision, 1)
  assert.equal(body.confirmSupplierOriginalOrder, true)
  assert.equal(modals.length, 1)
  assert.equal(storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...storage]), /VIN_SYNTHETIC|offline/)
  await p.prepare()
  p.onUnload()
  const reopened = await open()
  assert.equal(reopened.data.pending, true)
  const path = BASE + '/idempotency/' + body.idempotencyKey
  replies[path] = { ...receipt, draftId: uid(5) }
  await reopened.refresh()
  assert.equal(storage.size, 1)
  replies[path] = { ...receipt, draftId: body.draftId }
  await reopened.refresh()
  assert.equal(reopened.data.detail.id, id)
  assert.equal(storage.size, 0)
  assert.equal(calls.filter(c => c.path === BASE).length, 1)
})

test('算费超时按原单查询；旧等待目录不解锁，回执到达才解除', async () => {
  const { open, storage, calls, replies, modals } = fixture()
  const path = BASE + '/' + id
  replies[path] = receipt
  const p = await open({ id })
  await Promise.all([p.submitCoverage(), p.submitCoverage()])
  const next = await open()
  await next.submitCoverage()
  const submits = calls.filter(c => c.method === 'POST')
  assert.equal(submits.length, 1)
  assert.equal(modals.length, 1)
  assert.equal(submits[0].path, path + '/coverage')
  assert.equal(submits[0].body.expectedVersion, receipt.version)
  assert.match(submits[0].body.changes, /交强险:是/)
  assert.equal(storage.size, 1)
  replies[path] = { ...receipt, status: 'QUOTED', totalPremium: '123.40', insurerQuoteReference: 'TK-TEST' }
  await next.refresh()
  assert.equal(next.data.detail.totalPremium, '¥ 123.40')
  assert.equal(storage.size, 0)
  assert.ok(calls.every(c => !c.path.includes('/idempotency/')))
})

test('传统/新能源目录不默认首项，保额和免赔额来自原单，缺车损不得发全险', () => {
  for (const prefix of ['1', '2']) {
    const amount = { amountCname: '200万', amountEname: '2000000' }
    const a = { kindCode: prefix + '01', kindCName: '车损', isSelect: '1',
      deductibleAmounts: [{ amountCname: '0元', amountEname: '0' }] }
    const b = { kindCode: prefix + '02', kindCName: '三者', isSelect: '1', amounts: [amount] }
    const gift = { kindCode: 'ONLY_RECEIPT', kindCName: '只读赠送', isSelect: '1' }
    const detail = { mode: 'FULL', coverageOptions: [a, b, gift] }
    const rows = catalog(detail).options
    assert.equal(rows.length, 2)
    assert.throws(() => coverageText(detail, rows))
    const choices = rows.map(row => ({ ...row, selected: row.options[0] }))
    assert.match(coverageText(detail, choices), /驾乘险:否\n车损: 是\n车损免赔额: 0元\n三者: 200万/)
    assert.throws(() => coverageText({ ...detail, coverageOptions: [b] }, choices))
  }
})

test('本单建议只作提示，逐项选择并确认后仅发送人工选择的档位', async () => {
  const { open, calls, replies, modals } = fixture()
  const path = BASE + '/' + id
  replies[path] = { ...receipt, mode: 'FULL', coverageOptions: [
    { kindCode: '201', kindCName: '车损', isSelect: '1', recommendedLabel: '300元',
      deductibleAmounts: [{ amountCname: '0元', amountEname: '0' }, { amountCname: '300元', amountEname: '300' }] },
    { kindCode: '202', kindCName: '三者', isSelect: '1', recommendedLabel: '200万',
      amounts: [{ amountCname: '200万', amountEname: '2000000' }, { amountCname: '300万', amountEname: '3000000' }] },
    { kindCode: '205', kindCName: '外部电网', isSelect: '1', recommendedLabel: '投保',
      amounts: [{ amountCname: '投保', amountEname: '1' }, { amountCname: '不投保', amountEname: '2' }] },
  ] }
  const p = await open({ id })
  assert.deepEqual(p.data.choices.map(row => row.recommendedLabel), ['300元', '200万', '投保'])
  assert.ok(p.data.choices.every(row => !row.selected))
  await p.submitCoverage()
  assert.equal(modals.length, 0)
  assert.ok(calls.every(call => call.method === 'GET'))
  for (const [index, value] of [0, 1, 1].entries())
    p.chooseCoverage({ currentTarget: { dataset: { index } }, detail: { value } })
  await p.submitCoverage()
  assert.equal(modals.length, 1)
  assert.equal(calls.at(-1).path, path + '/coverage')
  assert.equal(calls.at(-1).body.changes, '动作:/model\n险种为:\n交强险:是\n驾乘险:否\n车损: 是\n车损免赔额: 0元\n三者: 300万\n外部电网: 不投保')
})

test('不展示缺失、伪造或重名目录的建议，刷新后不沿用旧提示', async () => {
  const { open, replies } = fixture()
  const path = BASE + '/' + id
  const amount = { amountCname: '200万', amountEname: '2000000' }
  const main = { kindCode: '102', kindCName: '三者', isSelect: '1', amounts: [amount], recommendedLabel: '200万' }
  const details = coverageOptions => ({ ...receipt, mode: 'THIRD_PARTY', coverageOptions })
  replies[path] = details([main])
  const p = await open({ id })
  assert.equal(p.data.choices[0].recommendedLabel, '200万')
  for (const recommendedLabel of [undefined, 2000000, '2000000', '200万 ', '200万\n驾乘险:是', ['200万']]) {
    replies[path] = details([{ ...main, recommendedLabel }])
    await p.refresh()
    assert.equal(p.data.choices[0].recommendedLabel, '')
    assert.equal(p.data.choices[0].selected, '')
  }
  for (const rows of [[], [main, main], [{ ...main, amounts: [amount, amount] }]]) {
    replies[path] = details(rows)
    await p.refresh()
    assert.deepEqual(p.data.choices, [])
    assert.ok(p.data.catalogError)
  }
})

test('确认框中换账号时不建单，不把资料传给新账号', async () => {
  const { open, storage, calls } = fixture()
  const p = await open()
  p.input(dataEvent('vin', 'VIN_SYNTHETIC'))
  p.changeAccount({ detail: { value: 0 } })
  wx.showModal = ({ success }) => { api.token = () => 'other'; success({ confirm: true }) }
  await p.prepare()
  assert.equal(storage.size, 0)
  assert.equal(p.data.ready, false)
  assert.equal(calls.filter(c => c.path === BASE).length, 0)
})

test('归档识别保留版本与候选，须手动采用，不重识别', async () => {
  const { open, replies, calls } = fixture()
  global.getApp = () => ({ loadConfig: async () => ({ ...conf, ocrAvailable: true, documentEvidenceAvailable: true }) })
  const p = await open()
  await p.saveDraft()
  media.selectSource = async () => 'CHAT'
  media.chooseImages = async () => [{ path: 'offline.jpg' }]
  wx.getFileSystemManager = () => ({ readFile: ({ success }) => success({ data: '/9j/AAAA' }) })
  const imageId = '02020202-0202-4202-8202-020202020202'
  const path = BASE + '/drafts/' + p.data.draftId + '/documents/' + imageId
  replies[path] = { id: imageId, draftVersion: 2, receipt: { status: 'RECOGNIZED', vehicle: { vin: 'VIN_SYNTHETIC' } } }
  await p.recognize()
  assert.equal(p.data.version, 2)
  assert.equal(p.data.form.vin, undefined)
  assert.ok(!JSON.stringify(p.data.candidates).includes('VIN_SYNTHETIC'))
  p.adopt({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(p.data.form.vin, 'VIN_SYNTHETIC')
  await p.saveDraft()
  assert.equal(calls.filter(c => c.path === path).length, 1)
  assert.equal(calls.at(-1).body.expectedVersion, 2)
  assert.ok(calls.every(c => c.path !== BASE))
})

// Use the real preflight and POST code; all wx calls stay inside this fixture.
function transport(handle) {
  const read = wx.getStorageSync
  wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } })
  const { base, env } = require('../config').apiTarget
  wx.getStorageSync = key => key === 'tk.token' ? { value: 'offline', backendMode: 'shared220', workbenchCustomer: false, base, env } : read(key)
  wx.request = handle
  api.post = transportPost
}

test('建单预检未通过时无 POST，保留本次资料供重新确认', async () => {
  const { open, storage, modals } = fixture()
  const p = await open()
  p.input(dataEvent('vin', 'VIN_SYNTHETIC'))
  p.changeAccount({ detail: { value: 0 } })
  await p.saveDraft()
  const requests = []
  let blocked = true
  transport(o => {
    requests.push(o.method)
    if (o.method === 'GET') return o.success({ statusCode: 200, data: { ...conf, readOnly: blocked } })
    o.success({ statusCode: 200, data: { ...receipt, draftId: o.data.draftId } })
  })
  await p.prepare()
  assert.deepEqual(requests, ['GET'])
  assert.equal(storage.size, 0)
  assert.equal(p.data.pending, false)
  assert.match(p.data.error, /尚未开放/)
  assert.equal(p.data.form.vin, 'VIN_SYNTHETIC')
  blocked = false
  await p.prepare()
  assert.deepEqual(requests, ['GET', 'GET', 'POST'])
  assert.equal(modals.length, 2)
  assert.equal(p.data.detail.id, id)
  p.onUnload()
})

test('算费预检超时只清理本次键；后台返回的同名错误不解锁', async () => {
  const { open, storage, replies } = fixture()
  replies[BASE + '/' + id] = receipt
  const p = await open({ id })
  const requests = []
  let offline = true
  transport(o => {
    requests.push(o.method)
    if (o.method === 'GET') return offline ? o.fail({ errMsg: 'timeout' }) : o.success({ statusCode: 200, data: conf })
    o.success({ statusCode: 503, data: { code: 'LIVE_CONFIG_UNVERIFIED', message: '已停止发送业务数据',
      notSent: true, idempotencyKey: o.data.idempotencyKey } })
  })
  await p.submitCoverage()
  assert.deepEqual(requests, ['GET'])
  assert.equal(storage.size, 0)
  assert.equal(p.data.pending, false)
  assert.equal(p.data.detail.id, id)
  offline = false
  await p.submitCoverage()
  await p.submitCoverage()
  assert.deepEqual(requests, ['GET', 'GET', 'POST'])
  assert.equal(storage.get(p._marker).attemptId, id)
  assert.equal(p.data.pending, true)
  assert.match(p.data.error, /查询原报价/)
  p.onUnload()
})

test('迟到的预检失败不删除后来写入的报价键；卸载后仅释放未发出的原键', async () => {
  for (const replaced of [false, true]) {
    const { open, storage, replies } = fixture()
    replies[BASE + '/' + id] = receipt
    const p = await open({ id })
    const another = { key: uid(7), draftId: uid(8) }
    transport(o => {
      assert.equal(o.method, 'GET')
      assert.equal(storage.get(p._marker).attemptId, id)
      if (replaced) storage.set(p._marker, another)
      p.onUnload()
      o.fail({ errMsg: 'timeout' })
    })
    await p.submitCoverage()
    assert.deepEqual(storage.get(p._marker), replaced ? another : undefined)
  }
})


test('交三跳过纯车损附加险，保留三者及多主险适用服务', () => {
  const risk = (kindCode, kindCName, label, yuan, upKindCode) => ({ kindCode, kindCName, isSelect: '1',
    upKindCode, amounts: [{ amountCname: label, amountEname: yuan }] })
  const detail = { mode: 'THIRD_PARTY', coverageOptions: [
    risk('201', '新能源车损险', '投保', '1'), risk('202', '三者', '200万', '2000000'),
    risk('106', '划痕险', '2000元', '2000'), risk('205', '外部电网', '投保', '1'),
    risk('110', '节假日翻倍', '投保', '1'), risk('274', '道路救援', '1次', '1', '201,202'),
  ] }
  const { options } = catalog(detail)
  assert.deepEqual(options.map(o => o.code), ['202', '110', '274'])
  const text = coverageText(detail, options.map(o => ({ code: o.code, selected: o.options[0] })))
  assert.match(text, /新能源车损险: 否\n三者: 200万\n节假日翻倍: 投保\n道路救援: 1次/)
  assert.doesNotMatch(text, /外部电网|划痕险/)
})

test('主险明确关闭而医保外为正值时要求人工调整，不替用户选择', () => {
  for (const prefix of ['1', '2']) {
    for (const [main, medical] of [['02', '73'], ['03', '78'], ['04', '79']]) {
      const codes = [...new Set([prefix + '02', prefix + main, medical])]
      const detail = { mode: 'THIRD_PARTY', coverageOptions: codes.map(kindCode => ({
        kindCode, kindCName: '险种' + kindCode, isSelect: '1',
        amounts: [{ amountCname: '不投保', amountEname: '2' }, { amountCname: '1万', amountEname: '10000' }],
      })) }
      const rows = catalog(detail).options.map(o => ({ code: o.code, selected: o.code === prefix + main ? '不投保' : '1万' }))
      const before = JSON.stringify(rows)
      assert.throws(() => coverageText(detail, rows), /未投保.*对应主险/)
      assert.equal(JSON.stringify(rows), before)
      rows.find(o => o.code === medical).selected = '不投保'
      assert.match(coverageText(detail, rows), new RegExp('险种' + medical + ': 不投保'))
    }
  }
})

test('协议保留名称、Java 换行符和两套三者代码的歧义目录无可选项', () => {
  const tier = { amountCname: '300万', amountEname: 3000000 }
  const main = { kindCode: '102', kindCName: '本车责任', isSelect: '1', amounts: [tier] }
  function rejected(rows) {
    const detail = { mode: 'THIRD_PARTY', coverageOptions: rows }
    assert.ok(catalog(detail).error)
    assert.throws(() => coverageText(detail, [{ code: '102', selected: '300万' }]), /险种目录/)
  }
  for (const kindCName of ['动作', '险种为', '交强险', '驾乘险', '驾乘产品', '车损免赔额'])
    rejected([{ ...main, kindCName }])
  for (const sep of ['\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
    rejected([{ ...main, kindCName: '三' + sep + '者' }])
    rejected([{ ...main, amounts: [{ ...tier, amountCname: '300' + sep + '万' }] }])
  }
  for (const amountEname of [false, [], {}, ['1']])
    rejected([{ ...main, amounts: [{ ...tier, amountEname }] }])
  rejected([main, { kindCode: '202', kindCName: '另一三者', isSelect: 0 }])
})

const ocrConfig = { ...conf, ocrAvailable: true, documentEvidenceAvailable: true }
const disabledOcr = [
  { ocrAvailable: false }, { ocrAvailable: undefined }, { ocrAvailable: 'true' },
  { documentEvidenceAvailable: false }, { documentEvidenceAvailable: undefined }, { documentEvidenceAvailable: 1 },
]
function selectImages(count = 1) {
  media.selectSource = async () => 'CHAT'
  media.chooseImages = async () => Array.from({ length: count }, (_, i) => ({ path: i + '.jpg' }))
  wx.getFileSystemManager = () => ({ readFile: ({ success }) => success({ data: '/9j/AAAA' }) })
}

test('共享识别要求双开关和已保存的草稿版本，缺任一条件不选图、不上传', async () => {
  let sourceCalls = 0
  media.selectSource = async () => { sourceCalls++ }
  for (const patch of [...disabledOcr, { dataSource: 'local-proxy' }]) {
    const { open, calls } = fixture()
    global.getApp = () => ({ loadConfig: async () => ({ ...ocrConfig, ...patch }) })
    const p = await open()
    await p.saveDraft()
    assert.equal(p.data.allowOcr, false)
    await p.recognize()
    assert.equal(calls.filter(c => c.method === 'POST').length, 1)
    p.onUnload()
  }
  const { open } = fixture()
  global.getApp = () => ({ loadConfig: async () => ocrConfig })
  const p = await open()
  assert.equal(p.data.allowOcr, true)
  await p.recognize()
  assert.match(p.data.error, /请先保存/)
  await p.saveDraft()
  p.input(dataEvent('vin', 'VIN_SYNTHETIC'))
  await p.recognize()
  assert.match(p.data.error, /请先保存/)
  assert.equal(sourceCalls, 0)
  p.onUnload()
})

test('逐张复核归档权限，预检失败不锁草稿；已发出但回执未知则必须重新读取', async () => {
  const { open } = fixture()
  global.getApp = () => ({ loadConfig: async () => ocrConfig })
  const p = await open()
  await p.saveDraft()
  selectImages()
  const requests = []
  let latest
  transport(o => {
    requests.push(o.method)
    if (o.method === 'GET') return latest ? o.success({ statusCode: 200, data: latest }) : o.fail({ errMsg: 'timeout' })
    assert.ok(o.url.includes('/drafts/' + p.data.draftId + '/documents/'))
    assert.equal(o.data.expectedVersion, 1)
    o.success({ statusCode: 503, data: { code: 'OCR_DISABLED', notSent: true } })
  })
  for (const patch of [...disabledOcr, null]) {
    latest = patch && { ...ocrConfig, ...patch }
    await p.recognize()
    assert.equal(p.data.stale, false)
    assert.equal(p.data.version, 1)
    assert.equal(p.data.images, 0)
    assert.equal(requests.at(-1), 'GET')
  }
  assert.ok(requests.every(op => op === 'GET'))
  latest = ocrConfig
  await p.recognize()
  await p.recognize()
  assert.equal(p.data.stale, true)
  assert.equal(requests.filter(op => op === 'POST').length, 1)
  p.onUnload()
})

test('同批第二张的识别开关关闭，保留首张回执和可编辑版本，不提交后续图片', async () => {
  const { open } = fixture()
  global.getApp = () => ({ loadConfig: async () => ocrConfig })
  const p = await open()
  await p.saveDraft()
  selectImages(3)
  const sequence = []
  transport(o => {
    sequence.push(o.method)
    if (o.method === 'GET') return o.success({ statusCode: 200,
      data: { ...ocrConfig, documentEvidenceAvailable: sequence.length === 1 } })
    assert.equal(o.data.expectedVersion, 1)
    assert.ok(o.url.includes('/drafts/' + p.data.draftId + '/documents/'))
    o.success({ statusCode: 200, data: { id: o.url.split('/').at(-1), draftVersion: 2,
      receipt: { status: 'RECOGNIZED', vehicle: { vin: 'VIN_SYNTHETIC' } } } })
  })
  await p.recognize()
  assert.deepEqual(sequence, ['GET', 'POST', 'GET'])
  assert.equal(p.data.images, 1)
  assert.equal(p.data.version, 2)
  assert.equal(p.data.stale, false)
  assert.equal(p.data.candidates.length, 1)
  assert.match(p.data.error, /识别尚未开放/)
  p.onUnload()
})

test('共享图片只能走带合法草稿编号、图片编号和版本的归档 POST 路径', async () => {
  fixture()
  const requests = []
  transport(o => { requests.push(o.method); o.success({ statusCode: 200, data: ocrConfig }) })
  const path = BASE + '/drafts/' + uid(7) + '/documents/' + uid(8)
  const body = { imageBase64: '/9j/AAAA', expectedVersion: 1 }
  for (const route of ['/shared220/ocr', BASE, BASE + '/drafts/' + uid(7), path + '?retry=1',
    path.replace(uid(7), 'invalid'), path.replace(uid(8), 'invalid')])
    await assert.rejects(api.post(route, body))
  for (const expectedVersion of [undefined, 0, -1, 1.5, '1'])
    await assert.rejects(api.post(path, { ...body, expectedVersion }))
  await assert.rejects(api.request('PUT', path, body))
  assert.deepEqual(requests, [])
  await api.post(path, body)
  assert.deepEqual(requests, ['GET', 'POST'])
})
