const test = require('node:test')
const assert = require('node:assert/strict')
const fmt = require('../utils/format')
const media = require('../utils/media')
const api = require('../utils/api')
const storage = new Map()
test('上传仅按实际字节显示进度；回执、消息和OCR分段，识别失败无需重传', async (t) => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 'synthetic' }
  const events = []
  const set = page.setData.bind(page)
  page.setData = (o) => { if ('uploadNote' in o) events.push([o.uploadNote,o.uploadProgress]); set(o) }
  t.mock.method(media, 'chooseImages', async () => [{ path: 'synthetic' }])
  const upload = t.mock.method(api, 'upload', async (_session, _file, _type, _source, progress) => {
    progress({ totalBytesSent: 5, totalBytesExpectedToSend: 0 })
    progress({ totalBytesSent: 5, totalBytesExpectedToSend: 10 })
    progress({ totalBytesSent: 10, totalBytesExpectedToSend: 10 })
    return { id: 'file' }
  })
  t.mock.method(api, 'post', async () => ({}))
  page.refreshMessages = async () => {}
  page.recognize = async () => false
  await page.uploadDocument('ALBUM')
  assert.ok(events.some(([s,p]) => p === null && !s.includes('%')))
  assert.ok(events.some(([s,p]) => p === 50 && s.includes('50%')))
  assert.ok(events.some(([s]) => s.includes('等待服务器确认')))
  assert.match(page.data.uploadNote, /资料已上传.*识别未完成.*无需重传/)
  assert.equal(upload.mock.callCount(), 1)
})
function resetWx() {
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
    showToast() {},
    pageScrollTo() {},
  }
  storage.clear()
  storage.set('tk.devApiOrigin', 'http://127.0.0.1:18080')
}
function assistantPage() {
  let captured
  global.Page = (value) => {
    captured = value
  }
  delete require.cache[require.resolve('../pages/assistant/index')]
  require('../pages/assistant/index')
  const page = Object.assign({}, captured, {
    data: structuredClone(captured.data),
    setData(values) {
      for (const [key,value] of Object.entries(values)) {
        if (key.startsWith('form.')) this.data.form[key.slice(5)] = value
        else this.data[key] = value
      }
    },
  })
  page._fileCache = Object.create(null)
  return page
}
test('上传先选图片来源，随后自动上传识别，不要求选择资料类型', async () => {
  resetWx()
  wx.getSystemInfoSync = () => ({ platform: 'ios' })
  wx.showActionSheet = (options) => {
    assert.deepEqual(options.itemList, [
      '从本地相册选择',
      '从微信群 / 聊天记录选择',
      '拍摄照片',
    ])
    options.success({ tapIndex: 1 })
  }
  const page = assistantPage()
  page.data.session = { id: 's1' }
  const selected = []
  page.uploadDocument = async (source) => selected.push(source)
  await page.addAttachment()
  assert.deepEqual(selected, ['CHAT'])
  assert.equal(page.data.selectingUploadSource, false)
})
test('多图逐张识别：不猜座位/用途，不覆盖已存或手动清空的值，冲突未确认不能PUT/报价', async (t) => {
  resetWx()
  const p=assistantPage()
  const s={id:'test-s',vehicleType:'CAR',stage:1,status:'BOT',vehicleRevision:1,vehicle:{engineNo:'SAVED'},quotes:[]}
  p.applySession(s);p.openForm()
  assert.equal(p.data.form.seatCount,'');assert.equal(p.data.form.useNature,'')
  const drafts={
    a:{status:'RECOGNIZED',vehicle:{engineNo:'A',ownerName:'甲',plateNo:'TEST',seatCount:5,useNature:'家庭自用'},reviewFields:['seatCount','useNature']},
    b:{status:'RECOGNIZED',vehicle:{engineNo:'B',ownerName:'乙',brandModel:'新字段'},reviewFields:[]},
  }
  t.mock.method(media,'chooseImages',async()=>[{path:'a'},{path:'b'}])
  t.mock.method(api,'upload',async(_sid,file)=>({id:file.path}))
  const ocr=[]
  t.mock.method(api,'post',async(path,body)=>{
    if(path.endsWith('/ocr')){
      ocr.push(body.fileId)
      if(body.fileId==='b') p.formInput({currentTarget:{dataset:{field:'ownerName'}},detail:{value:''}})
      return drafts[body.fileId]
    }
    assert.ok(path.endsWith('/messages'));return {}
  })
  const put=t.mock.method(api,'put',async(_path,vehicle)=>({...s,vehicleRevision:2,vehicle}))
  p.refreshMessages=async()=>{}
  await p.uploadDocument('ALBUM')
  assert.deepEqual(ocr,['a','b'])
  assert.equal(p.data.form.engineNo,'SAVED');assert.equal(p.data.form.brandModel,'新字段')
  assert.equal(p.data.form.seatCount,'');assert.equal(p.data.form.useNature,'')
  assert.equal(p.data.form.ownerName,'');assert.deepEqual(p._ocrChoices.engineNo,['A','B'])
  assert.deepEqual(p._ocrChoices.ownerName,['乙']);assert.match(p.data.ocrReviewHint,/座位数/)
  p.closeForm();p.openForm()
  assert.equal(p.data.form.ownerName,'');assert.equal(p.data.ocrConflictRows.length,2)
  await p.saveVehicle();assert.equal(put.mock.callCount(),0)
  await p.requestQuote();assert.equal(p.data.showForm,true);assert.equal(ocr.length,2)
  p.resolveOcr({currentTarget:{dataset:{key:'engineNo',index:1}}})
  p.resolveOcr({currentTarget:{dataset:{key:'ownerName',index:'keep'}}})
  assert.equal(p.data.form.engineNo,'B');assert.equal(p.data.form.ownerName,'')
  assert.equal(p.data.ocrConflictRows.length,0)
  for(const [field,value] of [['ownerName','人工核对'],['seatCount','4'],['useNature','家庭自用']])
    p.formInput({currentTarget:{dataset:{field}},detail:{value}})
  await p.saveVehicle();assert.equal(put.mock.callCount(),1)
  const sent=put.mock.calls[0].arguments[1]
  assert.equal(sent.seatCount,4);assert.equal(sent.engineNo,'B');assert.equal(sent.ownerName,'人工核对')
  assert.equal(p.data.draftNeedsSave,false)
})
test('图片来源选择处理中重复点击不会重复上传', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's1' }
  let actionSheet
  let uploads = 0
  wx.showActionSheet = (options) => { actionSheet = options }
  page.uploadDocument = async (source) => {
    uploads++
    assert.equal(source, 'ALBUM')
  }
  const first = page.addAttachment()
  await Promise.resolve()
  await page.addAttachment()
  actionSheet.success({ tapIndex: 0 })
  await first
  assert.equal(uploads, 1)
})
test('取消或不可上传状态不会启动文件选择', async () => {
  resetWx()
  const page = assistantPage()
  page.uploadDocument = async () => assert.fail('不应启动上传')
  wx.showActionSheet = (options) => options.fail({ errMsg: 'showActionSheet:fail cancel' })
  await page.addAttachment()
  page.data.session = { id: 's1' }
  for (const values of [{ busy: true }, { uploading: true }, { canSend: false }]) {
    Object.assign(page.data, { busy: false, uploading: false, selectingUploadSource: false, canSend: true }, values)
    await page.addAttachment()
  }
  page.onHide()
})
test('万元输入精确变为元，拒绝负数及异常格式', () => {
  assert.equal(fmt.yuanFromWan('200'), '2000000')
  assert.equal(fmt.yuanFromWan('0.0001'), '1')
  assert.equal(fmt.yuanFromWan('1.2345'), '12345')
  assert.throws(() => fmt.yuanFromWan('-1'))
  assert.throws(() => fmt.yuanFromWan('1e5'))
  assert.throws(() => fmt.yuanFromWan('1.12345'))
})
test('保司选择只允许从报价目录中选择，处理中或结果未知时锁定', () => {
  resetWx()
  const page = assistantPage()
  page.data.carrierOptions = [
    { platformCode: 'TAIKANG', displayName: '泰康在线' },
    { platformCode: 'PICC', displayName: '中国人保财险' },
  ]
  page.selectCarrier({ detail: { value: '1' } })
  assert.equal(page.data.platformCode, 'PICC')
  assert.equal(page.data.selectedCarrierName, '中国人保财险')
  page.data.quoteUncertain = true
  page.selectCarrier({ detail: { value: '0' } })
  assert.equal(page.data.platformCode, 'PICC')
})
test('只接受支持的图片与10MB上限', () => {
  assert.equal(
    media.validateFile({ path: '/tmp/test.png', name: '行驶证.png', size: 100 })
      .size,
    100,
  )
  assert.throws(() =>
    media.validateFile({ path: 'x', name: 'test.pdf', size: 100 }),
  )
  assert.throws(() =>
    media.validateFile({ path: 'x', size: 10 * 1024 * 1024 + 1 }),
  )
  assert.throws(() =>
    media.validateFile({ path: 'x', type: 'video', size: 100 }),
  )
  assert.throws(() => media.validateFile({ size: 10 }))
})
test('微信聊天取消选择不触发上传，明确仅选图片', async () => {
  resetWx()
  let received
  wx.requirePrivacyAuthorize = (options) => options.success()
  wx.chooseMessageFile = (options) => {
    received = options
    options.fail({ errMsg: 'chooseMessageFile:fail cancel' })
  }
  assert.deepEqual(await media.chooseImages('CHAT'), [])
  assert.equal(received.type, 'image')
  assert.equal(received.count, 4)
})
test('开发者工具电脑导入使用本地文件选择器并标记WEB来源', async () => {
  resetWx()
  let received
  wx.requirePrivacyAuthorize = (options) => options.success()
  wx.getSystemInfoSync = () => ({ platform: 'devtools' })
  wx.chooseMessageFile = (options) => {
    received = options
    options.success({
      tempFiles: [
        { path: '/tmp/vehicle.png', name: 'vehicle.png', size: 100, type: 'image' },
      ],
    })
  }
  wx.showActionSheet = (options) => {
    assert.deepEqual(options.itemList, [
      '从本地选择 / 拖入图片',
      '从微信聊天记录选择图片',
    ])
    options.success({ tapIndex: 0 })
  }
  const selected = await media.selectSource()
  assert.equal(selected, 'WEB')
  const files = await media.chooseImages(selected)
  assert.equal(received.type, 'image')
  assert.equal(received.count, 4)
  assert.equal(files[0].path, '/tmp/vehicle.png')
})
test('开发者工具电脑可从聊天记录选择图片并标记CHAT来源', async () => {
  resetWx()
  wx.requirePrivacyAuthorize = (options) => options.success()
  wx.getSystemInfoSync = () => ({ platform: 'devtools' })
  wx.showActionSheet = (options) => {
    assert.deepEqual(options.itemList, [
      '从本地选择 / 拖入图片',
      '从微信聊天记录选择图片',
    ])
    options.success({ tapIndex: 1 })
  }
  assert.equal(await media.selectSource(), 'CHAT')
})
test('拒绝隐私授权后不打开相册', async () => {
  resetWx()
  let called = false
  wx.requirePrivacyAuthorize = (options) => options.fail()
  wx.chooseMedia = () => {
    called = true
  }
  await assert.rejects(media.chooseImages('ALBUM'))
  assert.equal(called, false)
})
test('API以Authorization头传令牌，401清理本地令牌', async () => {
  resetWx()
  api.setToken('unit-test-token')
  let captured
  wx.request = (options) => {
    captured = options
    options.success({ statusCode: 200, data: { items: [] } })
  }
  await api.get('/sessions')
  assert.equal(captured.header.Authorization, 'Bearer unit-test-token')
  assert(!captured.url.includes('unit-test-token'))
  wx.request = (options) =>
    options.success({
      statusCode: 401,
      data: { code: 'UNAUTHORIZED', message: '已过期' },
    })
  await assert.rejects(api.get('/auth/me'), { message: '已过期' })
  assert.equal(api.token(), '')
})
test('未登录不能请求受保护API', async () => {
  resetWx()
  let sent = false
  wx.request = () => {
    sent = true
  }
  await assert.rejects(api.get('/orders'), { message: '请先登录' })
  assert.equal(sent, false)
})
test('正式报价前提示补全行驶证发证日期，不向后端发送无效资料', async () => {
  resetWx()
  const page = assistantPage()
  page.data.mode = 'live'
  page.data.session = { id: 'session-date', quotes: [] }
  page.data.vehicleReviewed = true
  page.data.vehicle = {
    plateNo: '云A12345',
    vin: 'LHGCM82633A123456',
    registerDate: '2020-01-01',
    engineNo: 'ENGINE',
    brandModel: '车型',
    ownerName: '车主',
    useNature: '家庭自用',
    seatCount: 5,
    idNumber: '530102199001010011',
    address: '测试地址',
    phone: '13800000000',
  }
  const original = api.post
  api.post = async () => assert.fail('资料不齐时不应发起报价')
  try {
    await page.requestQuote()
    assert.match(page.data.quoteError, /行驶证发证日期/)
    assert.equal(page.data.quoting, false)
  } finally {
    api.post = original
  }
})

test('仅交强险忽略隐藏的商业保额输入并发送零商业保额', async () => {
  resetWx()
  const page = assistantPage()
  page.data.mode = 'demo'
  page.data.plan = 'COMPULSORY'
  page.data.thirdPartyWan = 'bad-hidden-value'
  page.data.session = { id: 'session-compulsory', quotes: [] }
  page.data.vehicleReviewed = true
  page.data.vehicle = {
    plateNo: '云A12345', vin: 'LHGCM82633A123456', registerDate: '2020-01-01',
    issueDate: '2020-01-01', engineNo: 'ENGINE', brandModel: '车型',
    ownerName: '车主', useNature: '家庭自用', seatCount: 5,
  }
  page.refresh = async () => {}
  page.schedulePoll = () => {}
  const original = api.post
  let sent
  api.post = async (_path, payload) => {
    sent = payload
    return { id: 'q1', status: 'QUOTED', totalPremium: '950.00', coverages: [] }
  }
  try {
    await page.requestQuote()
    assert.deepEqual(
      [sent.thirdPartyAmount, sent.driverAmount, sent.passengerAmount, sent.medicalAmount],
      ['0', '0', '0', '0'],
    )
    assert.equal(page.data.quoteError, '')
  } finally {
    api.post = original
  }
})

test('网络未知的报价持久标记并阻止再次提交', async () => {
  resetWx()
  const page = assistantPage()
  page.data.mode = 'demo'
  page.data.session = { id: 'session-test', quotes: [] }
  page.data.vehicleReviewed = true
  page.data.vehicle = {
    plateNo: 'TEST',
    vin: 'TEST',
    registerDate: '2020-01-01',
    issueDate: '2020-01-01',
    engineNo: 'TEST',
    brandModel: 'TEST',
    ownerName: 'TEST',
    useNature: '家庭自用',
    seatCount: 5,
  }
  page.schedulePoll = () => {}
  const original = api.post
  let count = 0
  api.post = async () => {
    count++
    throw Object.assign(new Error('offline'), { code: 'NETWORK_UNKNOWN' })
  }
  try {
    await page.requestQuote()
    assert.equal(page.data.quoteUncertain, true)
    assert(storage.get('tk.pendingQuote.session-test').key)
    await page.requestQuote()
    assert.equal(count, 1)
  } finally {
    api.post = original
  }
})
test('PROCESSING状态与旧报价无法清除待确认保护，新确定结果可清除', () => {
  resetWx()
  const page = assistantPage()
  storage.set('tk.pendingQuote.s1', { key: 'this-quote' })
  page.applySession({
    id: 's1',
    status: 'BOT',
    stage: 2,
    vehicleType: 'CAR',
    vehicle: {},
    quotes: [{ id: 'q1', status: 'QUOTED' }],
  })
  assert.equal(page.data.quoteUncertain, true)
  page.applySession({
    id: 's1',
    status: 'BOT',
    stage: 2,
    vehicleType: 'CAR',
    vehicle: {},
    quotes: [{ id: 'q2', status: 'PROCESSING', idempotencyKey: 'this-quote' }],
  })
  assert.equal(page.data.quoteUncertain, true)
  page.applySession({
    id: 's1',
    status: 'BOT',
    stage: 3,
    vehicleType: 'CAR',
    vehicle: {},
    quotes: [{ id: 'q2', status: 'QUOTED', idempotencyKey: 'this-quote' }],
  })
  assert.equal(page.data.quoteUncertain, false)
  assert.equal(page.data.stage, 2)
  assert.equal(storage.has('tk.pendingQuote.s1'), false)
})
test('摩托车入口不能发自动报价请求', async () => {
  resetWx()
  const page = assistantPage()
  page.data.isMotorcycle = true
  const original = api.post
  api.post = async () => {
    throw new Error('must not call')
  }
  try {
    await page.requestQuote()
    assert.equal(page.data.quoting, false)
  } finally {
    api.post = original
  }
})
test('离开会话页面清除定时器和活动标记', () => {
  resetWx()
  const page = assistantPage()
  page._active = true
  page._pollTimer = setTimeout(() => {
    throw new Error('unexpected timer')
  }, 30000)
  page.onHide()
  assert.equal(page._active, false)
  assert.equal(page._pollTimer, null)
})
test('跳过重复初始欢迎消息时仍推进游标', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's1' }
  const original = api.get
  api.get = async () => ({
    items: [{ id: 'welcome', seq: 1, role: 'ASSISTANT', content: 'welcome' }],
    cursor: 1,
  })
  try {
    await page.refreshMessages()
    assert.equal(page.data.cursor, 1)
    assert.equal(page.data.messages.length, 0)
  } finally {
    api.get = original
  }
})

test('人工申请未核定保费时不显示0元承保', () => {
  const order = fmt.order({
    vehicleType: 'MOTORCYCLE',
    quoteId: null,
    totalPremium: '0.00',
  })
  assert.equal(order.premiumPending, true)
  assert.equal(order.formattedPremium, '待人工核价')
})

test('机器人首次发送直接请求AI，不弹出授权框', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's-ai', status: 'BOT' }
  page.data.canSend = true
  page.data.messageText = '如何选保障？'
  page.schedulePoll = () => {}
  let sent
  wx.showModal = () => assert.fail('发送聊天不应弹出 AI 授权框')
  const originalPost = api.post
  const originalGet = api.get
  api.post = async (path, body, timeout) => {
    sent = { path, body, timeout }
    return { id: 'user-message' }
  }
  api.get = async () => ({ items: [], cursor: 2 })
  try {
    await page.sendMessage()
    assert.equal(sent.body.aiAssist, true)
    assert.equal(sent.body.content, '如何选保障？')
    assert.equal(sent.timeout, 30000)
    assert.equal(page.data.aiThinking, false)
    assert.equal(page.data.messageText, '')
  } finally {
    api.post = originalPost
    api.get = originalGet
  }
})

test('用户手动关闭AI后消息转给人工，不调用AI', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's-ai-deny', status: 'BOT' }
  page.data.canSend = true
  page.data.messageText = '你好'
  page.schedulePoll = () => {}
  page.refresh = async () => {}
  const sent = []
  page.data.aiAssistEnabled = false
  wx.showModal = () => assert.fail('关闭 AI 开关不应弹出授权框')
  const originalPost = api.post
  const originalGet = api.get
  api.post = async (path, body) => {
    sent.push({ path, body })
    if (path.endsWith('/handoff'))
      return {
        id: 's-ai-deny',
        status: 'WAITING',
        vehicleType: 'CAR',
        vehicle: {},
        quotes: [],
        stage: 1,
      }
    return { id: 'user-message' }
  }
  api.get = async () => ({ items: [], cursor: 2 })
  try {
    await page.sendMessage()
    assert.match(sent[0].path, /\/handoff$/)
    assert.equal(sent[1].body.aiAssist, false)
    assert.equal(sent[1].body.content, '你好')
    assert.equal(page.data.messageText, '')
    assert.equal(page.data.session.status, 'WAITING')
  } finally {
    api.post = originalPost
    api.get = originalGet
  }
})

test('排队会话默认开启AI并直接回复，不弹出授权框', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's-ai-accepted', status: 'WAITING' }
  page.data.canSend = true
  page.data.messageText = '第二个问题'
  page.refresh = async () => {}
  page.schedulePoll = () => {}
  let sent
  wx.showModal = () => assert.fail('排队会话不应弹出 AI 授权框')
  const originalPost = api.post
  api.post = async (_path, body) => {
    sent = body
    return { id: 'user-message' }
  }
  try {
    await page.sendMessage()
    assert.equal(sent.aiAssist, true)
  } finally {
    api.post = originalPost
  }
})

test('AI开关默认打开，旧版拒绝记录不会阻止默认回复', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's-waiting-off', status: 'WAITING' }
  page.data.canSend = true
  page.data.messageText = '66666'
  page.refresh = async () => {}
  page.schedulePoll = () => {}
  assert.equal(page.data.aiAssistEnabled, true)
  let sent
  wx.setStorageSync('tk.aiAssist.disabled.s-waiting-off', true)
  wx.showModal = () => assert.fail('首次发送不应弹出 AI 授权框')
  const originalPost = api.post
  api.post = async (_path, body) => {
    sent = body
    return { id: 'user-message' }
  }
  try {
    await page.sendMessage()
    assert.equal(sent.aiAssist, true)
    assert.equal(sent.content, '66666')
    assert.equal(page.data.aiAssistEnabled, true)
  } finally {
    api.post = originalPost
  }
})

test('输入栏不显示 AI 开关，人工接入后不会调用 AI', async () => {
  resetWx()
  const page = assistantPage()
  assert.equal(page.toggleAiAssist, undefined)
  const markup = require('node:fs').readFileSync(require('node:path').join(__dirname, '../pages/assistant/index.wxml'), 'utf8')
  assert.doesNotMatch(markup, /ai-assist-control|toggleAiAssist/)
  page.data.session = { id: 's-human', status: 'ACTIVE' }
  page.data.canSend = true
  page.data.messageText = '咨询人工客服'
  page.refresh = async () => {}
  page.schedulePoll = () => {}
  const originalPost = api.post
  try {
    let sent
    api.post = async (path, body) => { assert.ok(path.endsWith('/messages')); sent = body; return {} }
    await page.sendMessage()
    assert.equal(sent.aiAssist, false)
  } finally { api.post = originalPost }
})

test('空输入点击发送时提示先输入问题', async () => {
  resetWx()
  const page = assistantPage()
  page.data.session = { id: 's-empty', status: 'BOT' }
  page.data.canSend = true
  page.data.messageText = '   '
  let toast
  wx.showToast = (options) => { toast = options.title }
  const originalPost = api.post
  api.post = async () => assert.fail('空消息不应提交')
  try {
    await page.sendMessage()
    assert.equal(toast, '请先输入问题再发送')
  } finally {
    api.post = originalPost
  }
})

test('人工保费确认标记优先于金额与报价关联', () => {
  assert.equal(
    fmt.order({
      vehicleType: 'MOTORCYCLE',
      quoteId: null,
      totalPremium: null,
      premiumConfirmed: false,
    }).formattedPremium,
    '待人工核价',
  )
  assert.equal(
    fmt.order({
      vehicleType: 'MOTORCYCLE',
      quoteId: null,
      totalPremium: '240.00',
      premiumConfirmed: true,
    }).formattedPremium,
    '240.00',
  )
})

test('模拟报价状态保留并标明非正式报价', () => {
  const quote = fmt.quote({
    status: 'QUOTED',
    demo: true,
    totalPremium: '2570.00',
  })
  assert.equal(quote.demo, true)
  assert.equal(quote.statusLabel, '模拟报价')
  assert.equal(quote.formattedPremium, '2570.00')
})

test('模拟订单保留模拟标记供订单列表和详情页提示', () => {
  const order = fmt.order({
    status: 'PENDING_REVIEW',
    demo: true,
    totalPremium: '2570.00',
    quoteId: 'synthetic-quote',
  })
  assert.equal(order.demo, true)
  assert.equal(order.formattedPremium, '2570.00')
})

test('多个过期请求只触发一次登录页跳转', () => {
  resetWx()
  global.getCurrentPages = () => [{ route: 'pages/assistant/index' }]
  let navigation,
    calls = 0
  wx.navigateTo = (options) => {
    navigation = options
    calls++
  }
  const auth = require('../utils/auth')
  auth.ensureLogin()
  auth.ensureLogin()
  assert.equal(calls, 1)
  navigation.complete()
})
