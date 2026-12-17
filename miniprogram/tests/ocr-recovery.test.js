// No backend, real photos, or user storage. These fixtures enter via the actual assistant Page.
const test = require('node:test')
const assert = require('node:assert/strict')
const api = require('../utils/api')

const session = (changes = {}) => ({
  id: 'fixture-s1', status: 'BOT', vehicleType: 'CAR', vehicleRevision: 0,
  pendingOcrDraftCount: 2, vehicle: { engineNo: 'MANUALLY-SAVED' }, quotes: [], ...changes,
})
const item = (fileId, vehicle, reviewFields = []) => ({
  fileId, vehicle, reviewFields, status: 'RECOGNIZED', documentType: 'VEHICLE_LICENSE',
})
function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { resolve, reject, promise }
}
function setup(t, initial = session(), overrides = {}) {
  let pageDef, currentToken = 'synthetic-owner'
  const writes = [], reads = [], requests = [], store = new Map()
  store.set('tk.devApiOrigin', 'http://127.0.0.1:18080')
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => key === 'tk.token'
      ? { ...require('../config').apiTarget, value: currentToken, backendMode: 'standalone' }
      : store.get(key),
    setStorageSync: (key, value) => { writes.push([key, value]); store.set(key, value) },
    removeStorageSync: key => { writes.push([key]); store.delete(key) },
    showToast() {}, pageScrollTo() {},
  }
  global.Page = d => { pageDef = d }
  const file = require.resolve('../pages/assistant/index')
  delete require.cache[file]
  require(file)
  const page = { ...pageDef, data: structuredClone(pageDef.data), _active: true, _fileCache: {},
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key.startsWith('form.')) this.data.form[key.slice(5)] = value
        else this.data[key] = value
      }
    },
  }
  global.getCurrentPages = () => [page]
  for (const name of ['post', 'put', 'patch', 'upload', 'download']) {
    t.mock.method(api, name, (...args) => {
      writes.push([name, ...args])
      if (overrides[name]) return overrides[name](...args)
      throw Error('unexpected ' + name)
    })
  }
  t.mock.method(api, 'get', async (path, auth = true) => {
    reads.push(path)
    assert.equal(auth, true, 'OCR 草稿不是匿名接口')
    if (path.endsWith('/ocr-drafts')) {
      const request = deferred()
      requests.push(request)
      return request.promise
    }
    if (path === '/sessions/' + page.data.session.id) return overrides.sessionRead ? overrides.sessionRead() : page.data.session
    if (path.includes('/messages?')) return { items: [] }
    throw Error('Unexpected path')
  })
  page.applySession(initial)
  return { page, writes, reads, requests, setToken(value) { currentToken = value } }
}

test('恢复只做一次授权 GET；保存值不被覆盖，手动删空和多图冲突留待人工解决', async t => {
  const { page, reads, writes, requests } = setup(t)
  assert.equal(page.data.pendingOcrDraftCount, 2)
  assert.deepEqual(reads, [], '进入会话不自动读取草稿')
  const before = structuredClone(page.data.session.vehicle)
  page.openForm()
  const input = (field, value) => page.formInput({ currentTarget: { dataset: { field } }, detail: { value } })
  input('ownerName', '测试手填')
  input('ownerName', '')
  page.closeForm()
  const reply = { vehicleRevision: 0, items: [
    item('fixture-a', { ownerName: '识别候选甲', engineNo: 'OCR-A', brandModel: '合成车型', seatCount: 7 }, ['seatCount']),
    item('fixture-b', { ownerName: '识别候选乙', engineNo: 'OCR-B' }),
  ] }
  const first = page.restoreOcrDrafts(), repeatTap = page.restoreOcrDrafts()
  await Promise.resolve()
  assert.deepEqual(reads, ['/sessions/fixture-s1/ocr-drafts'])
  requests[0].resolve(reply)
  await Promise.all([first, repeatTap])
  assert.equal(page.data.showForm, true)
  assert.equal(page.data.draftNeedsSave, true)
  assert.equal(page.data.form.ownerName, '')
  assert.equal(page.data.form.engineNo, before.engineNo)
  assert.equal(page.data.form.brandModel, '合成车型')
  assert.equal(page.data.form.seatCount, '')
  assert.match(page.data.ocrReviewHint, /座位数/)
  assert.deepEqual(page.data.session.vehicle, before)
  assert.equal(page.data.vehicle.engineNo, before.engineNo)
  assert.equal(page.data.vehicle.brandModel, '')
  assert.deepEqual(page.data.ocrConflictRows.map(r => r.key).sort(), ['engineNo', 'ownerName'])
  await page.saveVehicle()
  assert.match(page.data.formError, /冲突|核对/)
  for (const key of ['ownerName', 'engineNo']) {
    page.resolveOcr({ currentTarget: { dataset: { key, index: 'keep' } } })
  }
  page.closeForm()
  // A repeated read of the same file must not resurrect a choice already made by the user.
  const reopen = page.restoreOcrDrafts()
  await Promise.resolve()
  requests[1]?.resolve(reply)
  await reopen
  assert.deepEqual(page.data.ocrConflictRows, [])
  assert.equal(page.data.form.ownerName, '')
  assert.equal(page.data.form.engineNo, before.engineNo)
  assert.deepEqual(writes, [], '恢复、查看与处理候选均不持久化、不重新上传/识别/报价')
})

for (const scenario of ['换会话', '本地修订更新', '服务器已换修订', '隐藏页面', '页面卸载', '切换账号']) {
  test('迟到的恢复响应不能填表：' + scenario, async t => {
    const { page, requests, writes, setToken } = setup(t)
    const call = page.restoreOcrDrafts()
    await Promise.resolve()
    assert.equal(requests.length, 1)
    if (scenario === '换会话') page.applySession(session({ id: 'fixture-s2' }))
    if (scenario === '本地修订更新') page.applySession(session({ vehicleRevision: 1 }))
    if (scenario === '隐藏页面') page.onHide()
    if (scenario === '页面卸载') page.onUnload()
    if (scenario === '切换账号') setToken('synthetic-different-owner')
    requests[0].resolve({ vehicleRevision: scenario === '服务器已换修订' ? 1 : 0,
      items: [item('fixture-delay', { ownerName: 'STALE-SENTINEL' })] })
    await call
    assert.doesNotMatch(JSON.stringify(page.data), /STALE-SENTINEL/)
    assert.equal(page.data.showForm, false)
    assert.equal(page.data.draftNeedsSave, false)
    assert.deepEqual(writes, [])
  })
}

test('可选计数缺失或为零时不尝试获取识别草稿', async t => {
  const old = session()
  delete old.pendingOcrDraftCount
  const { page, reads } = setup(t, old)
  await page.restoreOcrDrafts()
  page.applySession(session({ pendingOcrDraftCount: 0 }))
  await page.restoreOcrDrafts()
  assert.deepEqual(reads, [])
})

test('切换后旧请求完成不会释放新会话正在进行的恢复', async t => {
  const { page, reads, writes, requests } = setup(t)
  const first = page.restoreOcrDrafts()
  await Promise.resolve()
  page.applySession(session({ id: 'fixture-s2' }))
  const second = page.restoreOcrDrafts()
  await Promise.resolve()
  assert.deepEqual(reads, ['/sessions/fixture-s1/ocr-drafts', '/sessions/fixture-s2/ocr-drafts'])
  requests[0].resolve({ vehicleRevision: 0, items: [item('fixture-old', { engineNo: 'STALE-SENTINEL' })] })
  await first
  assert.equal(page.data.recoveringOcrDrafts, true)
  assert.doesNotMatch(JSON.stringify(page.data), /STALE-SENTINEL/)
  requests[1].resolve({ vehicleRevision: 0, items: [item('fixture-new', { brandModel: '合成新会话车型' })] })
  await second
  assert.equal(page.data.form.brandModel, '合成新会话车型')
  assert.equal(page.data.recoveringOcrDrafts, false)
  assert.deepEqual(writes, [])
})

test('恢复失败可手动重试；服务端回空列表不把草稿当作已保存信息', async t => {
  const { page, reads, writes, requests } = setup(t)
  const first = page.restoreOcrDrafts()
  await Promise.resolve()
  requests[0].reject(Object.assign(new Error('synthetic raw upstream'), { status: 404 }))
  await first
  assert.equal(page.data.showForm, false)
  assert.ok(page.data.ocrRecoveryNote)
  assert.doesNotMatch(page.data.ocrRecoveryNote, /synthetic raw upstream/)
  const second = page.restoreOcrDrafts()
  await Promise.resolve()
  requests[1].resolve({ vehicleRevision: 0, items: [] })
  await second
  assert.equal(page.data.showForm, false)
  assert.equal(page.data.draftNeedsSave, false)
  assert.equal(page.data.pendingOcrDraftCount, 0)
  assert.equal(reads.length, 2)
  assert.deepEqual(writes, [])
})

function reviewConflict(t, baseRevision, readLatest) {
  const vehicle = { plateNo: 'TEST-FIXTURE', ownerName: '合成甲', useNature: '家庭自用', seatCount: 4 }
  const original = session({ vehicleRevision: baseRevision, vehicle })
  const newer = session({ vehicleRevision: baseRevision + 1, vehicle: { ...vehicle, ownerName: '合成乙' } })
  let putCount = 0
  const result = setup(t, original, {
    put(path, body) {
      assert.equal(path, '/sessions/fixture-s1/vehicle')
      if (++putCount === 1) throw Object.assign(Error('测试修订冲突'), { status: 409, code: 'VEHICLE_REVISION_CHANGED' })
      const { expectedVehicleRevision, ...saved } = body
      return session({ vehicleRevision: newer.vehicleRevision + 1, vehicle: saved })
    },
    sessionRead: () => readLatest(original, newer),
  })
  result.page.openForm()
  result.page.formInput({ currentTarget: { dataset: { field: 'ownerName' } }, detail: { value: '旧稿人工编辑' } })
  return { ...result, puts: () => result.writes.filter(([name]) => name === 'put').map(([, , body]) => body) }
}

test('零版草稿保存带 expectedVehicleRevision=0；409 仅刷新，显式舍弃后用新版再核对再保存', async t => {
  const { page, reads, puts } = reviewConflict(t, 0, (_, latest) => latest)
  await page.saveVehicle()
  assert.deepEqual(puts().map(body => body.expectedVehicleRevision), [0])
  assert.ok(reads.includes('/sessions/fixture-s1'))
  assert.equal(page.data.session.vehicleRevision, 1)
  assert.equal(page.data.form.ownerName, '旧稿人工编辑')
  assert.equal(page.data.staleDraftRevision, true)
  page.closeForm()
  page.openForm()
  assert.equal(page.data.form.ownerName, '旧稿人工编辑')
  await page.saveVehicle()
  assert.equal(puts().length, 1, '未舍弃旧表单不可重写')
  await page.discardStaleDraft()
  assert.equal(page.data.staleDraftRevision, false)
  assert.equal(page.data.form.ownerName, '合成乙')
  assert.equal(puts().length, 1, '舍弃并刷新不能自动提交')
  page.formInput({ currentTarget: { dataset: { field: 'ownerName' } }, detail: { value: '新版本人工核对' } })
  await page.saveVehicle()
  assert.deepEqual(puts().map(v => [v.expectedVehicleRevision, v.ownerName]), [[0, '旧稿人工编辑'], [1, '新版本人工核对']])
})

for (const scenario of ['读取失败', '仍是原版本']) {
  test('409 后' + scenario + '不能重新启用保存', async t => {
    const { page, reads, puts } = reviewConflict(t, 7, original => {
      if (scenario === '读取失败') throw new Error('synthetic: offline')
      return original
    })
    await page.saveVehicle()
    assert.deepEqual(puts().map(body => body.expectedVehicleRevision), [7])
    assert.ok(reads.includes('/sessions/fixture-s1'))
    await page.discardStaleDraft()
    page.closeForm()
    page.openForm()
    assert.equal(page.data.staleDraftRevision, true)
    assert.equal(page.data.form.ownerName, '旧稿人工编辑')
    await page.saveVehicle()
    assert.equal(puts().length, 1)
  })
}

function quoteReadySession(pendingCount) {
  const s = session({vehicleRevision: 1, vehicle: {
    plateNo: 'QA-PLATE', vin: 'TEST1234567890123', engineNo: 'QA-ENGINE',
    registerDate: '2020-01-02', issueDate: '2020-01-03', brandModel: '测试车型',
    ownerName: '合成测试', useNature: '家庭自用', seatCount: 4,
  }})
  if (pendingCount === undefined) delete s.pendingOcrDraftCount
  else s.pendingOcrDraftCount = pendingCount
  return s
}
test('仅提交表单合入的 POST/GET 识别标记；同一文件的新标记要核对新候选', async t => {
  const initial = quoteReadySession(9)
  const { page, writes, requests } = setup(t, initial, {
    post: () => ({...item('one', {address:'第一次合成地址'}), reviewMark:'fixture-v1'}),
    put: () => ({...initial, vehicleRevision:2, pendingOcrDraftCount:0}),
  })
  await page.recognize('one')
  assert.equal(page.data.form.address,'第一次合成地址')
  const recovering=page.restoreOcrDrafts()
  requests[0].resolve({vehicleRevision:1,items:[
    {...item('one',{address:'新的合成地址'}), reviewMark:'fixture-v2'},
    {...item('two',{registerDate:'2020-01-02'}), reviewMark:'fixture-two'},
    item('legacy',{brandModel:'测试车型'}),
    {...item('not-merged',null), reviewMark:'not-seen'},
  ]})
  await recovering
  await page.saveVehicle()
  assert.equal(writes.filter(([key])=>key==='put').length,0)
  assert.deepEqual(page.data.ocrConflictRows.map(({key})=>key),['address'])
  page.resolveOcr({currentTarget:{dataset:{key:'address',index:0}}})
  await page.saveVehicle()
  const puts=writes.filter(([key])=>key==='put')
  assert.equal(puts.length,1)
  assert.equal(puts[0][2].address,'新的合成地址')
  assert.deepEqual(puts[0][2].reviewedOcrDrafts,[{fileId:'one',reviewMark:'fixture-v2'},{fileId:'two',reviewMark:'fixture-two'}])
  assert.ok(!writes.filter(([key])=>!['post','put'].includes(key)).some(row=>JSON.stringify(row).includes('fixture-v')))
})
for(const empty of [true,false]) {
  test('同修订号的 OCR_DRAFTS_CHANGED：不自动重试，用户可载入'+(empty?'已清空':'已更新')+'的识别集后再保存',async t=>{
    const initial=quoteReadySession(0)
    let saves=0
    const {page,reads,requests,writes}=setup(t,initial,{
      put:() => {
        if(++saves===1) throw Object.assign(Error('synthetic'),{status:409,code:'OCR_DRAFTS_CHANGED'})
        return {...initial,vehicleRevision:2}
      },
    })
    page.openForm()
    page.formInput({currentTarget:{dataset:{field:'address'}},detail:{value:'未保存的人工修改'}})
    await page.saveVehicle()
    await page.saveVehicle()
    assert.equal(page.data.staleDraftRevision,true)
    assert.equal(page.data.form.address,'未保存的人工修改')
    assert.equal(requests.length,0)
    assert.equal(saves,1)
    const action=page.discardStaleDraft()
    await new Promise(resolve=>setImmediate(resolve))
    requests[0].reject(Error('synthetic offline'))
    await action
    assert.equal(page.data.form.address,'未保存的人工修改')
    assert.equal(page.data.staleDraftRevision,true)
    const retry=page.discardStaleDraft()
    await new Promise(resolve=>setImmediate(resolve))
    requests[1].resolve({vehicleRevision:1,items:empty?[]:[{...item('new',{address:'新的合成地址'}),reviewMark:'new-mark'}]})
    await retry
    assert.equal(page.data.session.vehicleRevision,1)
    assert.equal(page.data.staleDraftRevision,false)
    assert.equal(page.data.form.address,empty?'':'新的合成地址')
    assert.equal(saves,1)
    await page.saveVehicle()
    const puts=writes.filter(([key])=>key==='put')
    assert.equal(puts.length,2)
    assert.deepEqual(puts.map(row=>row[2].reviewedOcrDrafts),[[],empty?[]:[{fileId:'new',reviewMark:'new-mark'}]])
    assert.deepEqual(reads.filter(p=>p.endsWith('/ocr-drafts')),Array(2).fill('/sessions/fixture-s1/ocr-drafts'))
  })
}
test('已知尚有 OCR 草稿，即使已核对的车辆资料完整也不能发起新报价', async t => {
  const { page, writes, reads } = setup(t, quoteReadySession(2))
  page.setData({ mode: 'demo', vehicleReviewed: true })
  await page.requestQuote()
  await page.requestQuote()
  assert.match(page.data.quoteError, /恢复.*草稿/)
  assert.equal(page.data.quoteUncertain, false)
  assert.deepEqual(writes, [], '不能 POST 报价或落待查询业务键')
  assert.deepEqual(reads, [], '报价按钮不应擅自恢复或重跑 OCR')
})

for (const count of [undefined, 0]) {
  test('客户端草稿数' + (count === undefined ? '缺失' : '为零') + '，后台拒发只清此次 marker 并 GET 更新，不重发', async t => {
    const s = quoteReadySession(count), fresh = quoteReadySession(1)
    const { page, writes, reads } = setup(t, s, {
      post(path) {
        assert.equal(path, '/sessions/fixture-s1/quotes')
        throw Object.assign(Error('synthetic upstream'), { status: 409, code: 'OCR_DRAFT_REVIEW_REQUIRED' })
      },
      sessionRead: () => fresh,
    })
    const markerKey = 'tk.pendingQuote.' + s.id
    const otherKey = 'tk.pendingQuote.fixture-other'
    wx.setStorageSync(otherKey, {key: 'other-key'})
    page.setData({ mode: 'demo', vehicleReviewed: true })
    await page.requestQuote()
    assert.equal(writes.filter(([name]) => name === 'post').length, 1)
    assert.equal(writes.some(([k, value]) => k === markerKey && !!value?.key), true)
    assert.equal(wx.getStorageSync(markerKey), undefined)
    assert.deepEqual(wx.getStorageSync(otherKey), {key: 'other-key'})
    assert.ok(reads.includes('/sessions/fixture-s1'))
    assert.equal(reads.some(p => p.endsWith('/ocr-drafts')), false, '不自动把草稿带入表单')
    assert.equal(page.data.pendingOcrDraftCount, 1)
    assert.equal(page.data.quoteUncertain, false)
    assert.equal(page.data.showForm, false)
    assert.match([page.data.quoteError, page.data.error, page.data.ocrRecoveryNote].join(' '), /恢复.*草稿/)
    await page.requestQuote()
    assert.equal(writes.filter(([name]) => name === 'post').length, 1)
  })
}
