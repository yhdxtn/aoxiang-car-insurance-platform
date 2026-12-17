const test = require('node:test')
const assert = require('node:assert/strict')
const vehicle = {
  vehicleType: 'CAR', plateNo: 'TEST', vin: 'AAAAAAAAAAAAAAAAA', engineNo: 'TEST',
  brandModel: 'TEST', ownerName: '合成车主', useNature: '家庭自用', seatCount: 5,
  registerDate: '2020-01-01', issueDate: '2020-01-01', phone: '13900000000',
}
const future = () => new Date(Date.now() + 600000).toISOString()
function harness() {
  const store = new Map([['tk.devApiOrigin', 'http://127.0.0.1:18080']])
  const ctx = {
    log: [], modals: [], session: { id: 's-test', status: 'BOT', vehicleType: 'CAR', stage: 2, vehicleRevision: 1, vehicle, quotes: [] },
    onQuote(o) {
      const q = {id:'q-test', vehicleRevision:1, idempotencyKey:o.data.idempotencyKey, status:'QUOTED', validUntil:future(), totalPremium:'123.45', demo:true}
      this.session.quotes = [q]
      return {statusCode:200, data:q}
    },
  }
  global.wx = {
    getAccountInfoSync: () => ({miniProgram:{envVersion:'develop'}}),
    getStorageSync: k => store.get(k), setStorageSync: (k,v) => store.set(k,v), removeStorageSync: k => store.delete(k),
    pageScrollTo(){}, showToast(){}, navigateTo(){}, showModal(o){ctx.modals.push(o)},
    request(o) {
      // In-memory transport only; no request can leave this process.
      const p = new URL(o.url).pathname.replace('/api/v1','')
      ctx.log.push([o.method,p])
      let res
      if (o.method==='POST' && p.endsWith('/quotes')) res=ctx.onQuote(o)
      else if (o.method==='POST' && p.endsWith('/check-result')) res=ctx.onCheck(o)
      else if (o.method==='PUT' && p.endsWith('/vehicle')) {ctx.session.vehicle=o.data;res={statusCode:200,data:ctx.session}}
      else if (o.method==='POST' && p.endsWith('/ocr')) res={statusCode:200,data:{status:'RECOGNIZED',vehicle}}
      else if (o.method==='POST' && p.endsWith('/orders')) {ctx.session.orderId='o-test'; res={statusCode:200,data:{id:'o-test'}}}
      else if (o.method==='GET' && p==='/sessions/s-test') res={statusCode:200,data:ctx.session}
      else if (o.method==='GET' && p.endsWith('/messages')) res={statusCode:ctx.chatDown?503:200,data:{items:[]}}
      else throw new Error('Unexpected fixture request: '+o.method+' '+p)
      if(res.fail) o.fail({errMsg:'request:fail timeout'})
      else o.success(structuredClone(res))
    },
  }
  require('../utils/api').setToken('offline-fixture')
  let spec
  global.Page = s => {spec=s}
  const modulePath = require.resolve('../pages/assistant/index')
  delete require.cache[modulePath]; require(modulePath)
  ctx.newPage = () => {
    const page={...spec, data:structuredClone(spec.data), setData(o){Object.assign(this.data,o)}, schedulePoll(){}}
    page.data.mode='demo'; page.applySession(structuredClone(ctx.session)); return page
  }
  ctx.page=ctx.newPage()
  ctx.posts=()=>ctx.log.filter(([m,p])=>m==='POST' && p.endsWith('/quotes')).length
  return ctx
}
test('OCR只产生草稿；聊天刷新失败也可核对；保存后重开须人工确认；重复确认同方案不再发POST',async()=>{
  const t=harness(); let p=t.page
  t.chatDown=true; await p.recognize('synthetic-file')
  assert.equal(p.data.showForm,true); assert.equal(t.log.some(([m])=>m==='PUT'),false)
  t.chatDown=false; await p.saveVehicle(); p=t.newPage()
  assert.equal(p.data.stage,1); await p.requestQuote(); assert.equal(t.posts(),0)
  p.confirmVehicle(); await p.requestQuote()
  assert.equal(p.data.quote.formattedPremium,'123.45')
  p=t.newPage(); p.confirmVehicle(); await p.requestQuote(); assert.equal(t.posts(),1)
  t.session.vehicleRevision=2; await p.refresh(); assert.equal(p.data.vehicleReviewed,false); assert.equal(p.data.quote,null)
  assert.equal(p.data.stage,1)
})
test('报价超时只查GET；其他业务键的报价不得解锁；重开后认回原键、不重复提交',async()=>{
  const t=harness(); let key
  t.onQuote=o=>{key=o.data.idempotencyKey;t.session.quotes=[{id:'other',idempotencyKey:'other',status:'QUOTED'}];return {fail:true}}
  let p=t.page; p.confirmVehicle(); await p.requestQuote()
  assert.equal(p.data.quoteUncertain,true); assert.equal(p.data.quote,null)
  assert.ok(t.log.some(([m,path])=>m==='GET' && path==='/sessions/s-test'))
  p=t.newPage(); await p.requestQuote(); assert.equal(t.posts(),1)
  t.session.quotes.push({id:'mine',status:'QUOTED',idempotencyKey:key,validUntil:future(),demo:true})
  await p.refresh(); assert.equal(p.data.quote.id,'mine'); assert.equal(p.data.quoteUncertain,false); assert.equal(p.data.quoteError,'')
  await p.requestQuote(); assert.equal(t.posts(),1)
})
for(const code of ['QUOTE_ALREADY_AVAILABLE','QUOTE_STATE_PENDING']) test(code+' 用409指向的原记录读取结果，不重POST',async()=>{
  const t=harness(), p=t.page; p.confirmVehicle()
  const target={id:'blocking',idempotencyKey:'another-device',status:code==='QUOTE_STATE_PENDING'?'PROCESSING':'QUOTED',validUntil:future()}
  t.onQuote=()=>{t.session.quotes=[{id:'unrelated',status:'QUOTED'},target];return {statusCode:409,data:{code,existingQuoteId:target.id}}}
  await p.requestQuote(); assert.equal(p.data.quote.id,target.id); assert.equal(t.posts(),1)
  if (code==='QUOTE_STATE_PENDING') {
    assert.equal(p.data.quoteUncertain,true); await p.requestQuote(); assert.equal(t.posts(),1)
    target.status='QUOTED'; await p.refresh()
  } else {await p.requestQuote(); assert.equal(t.posts(),1)}
  assert.equal(p.data.quoteUncertain,false); assert.equal(p.data.quote.id,target.id)
})
test('连续点投保确认只弹一个对话框、只提交一单；成功后不再弹出',async()=>{
  const t=harness(), p=t.page; p.confirmVehicle(); await p.requestQuote(); p.chooseQuote()
  const a=p.submitOrder(); const b=p.submitOrder(); assert.equal(t.modals.length,1)
  t.modals[0].success({confirm:true}); await Promise.all([a,b]); await p.submitOrder()
  assert.equal(t.modals.length,1); assert.equal(t.log.filter(([m,s])=>m==='POST'&&s.endsWith('/orders')).length,1)
})
test('他端修改车辆：带已核对的版本发起；409后只GET，要求重新核对新版本',async()=>{
  const t=harness(), p=t.page
  p.confirmVehicle()
  t.onQuote=(o)=>{
    assert.equal(o.data.vehicleRevision,1)
    t.session.vehicleRevision=2
    return {statusCode:409,data:{code:'VEHICLE_REVISION_CHANGED'}}
  }
  await p.requestQuote()
  assert.equal(p.data.session.vehicleRevision,2)
  assert.equal(p.data.vehicleReviewed,false)
  assert.equal(p.data.stage,1)
  assert.match(p.data.error,/重新核对/)
  await p.requestQuote()
  assert.equal(t.posts(),1)
  p.confirmVehicle(); assert.equal(p.data.vehicleReviewed,true)
})
test('同一笔三端合成报价：结果、历史与刷新后的编号保持原值；未返回的保司号绝不补造',async()=>{
  const t=harness()
  // Exact public test identifiers from the cross-web strict-loopback drill; not a carrier quote.
  const id='24b6020f-e655-4f34-ab90-b94f6c8909eb', ref='FIXTURE-REF-'+id
  const q={id,supplierQuoteRef:ref,status:'QUOTED',demo:false,revision:2,vehicleRevision:1,totalPremium:'123.45',validUntil:future()}
  const prev={id:'older-qa',status:'SUPERSEDED',revision:1,policyNo:'not-a-quote',supplierOrderId:'not-a-quote'}
  t.session.quotes=[q,prev]
  const p=t.newPage(), copied=[]
  wx.setClipboardData=({data})=>copied.push(data)
  p.toggleQuoteNumber(); p.toggleQuoteHistory()
  for (let pass=0;pass<2;pass++) {
    assert.equal(p.data.expandedQuoteId,id)
    assert.deepEqual(p.data.quote.reference,p.data.quoteHistoryRefs[0])
    assert.equal(p.data.quote.reference.supplierQuoteRef,ref)
    assert.match(p.data.quote.reference.supplierLabel,/测试/)
    assert.equal(p.data.quoteHistoryRefs[1].supplierQuoteRef,'')
    for(const [which,kind] of [[id,'id'],[id,'supplierQuoteRef'],[prev.id,'supplierQuoteRef'],[prev.id,'policyNo']])
      p.copyQuoteReference({currentTarget:{dataset:{id:which,kind}}})
    await p.refresh()
  }
  assert.deepEqual(copied,[id,ref,id,ref])
})
test('查状态只在明确点击时查匹配原单；老服务器保持防重、成功只读原单、连点合并',async()=>{
  const t=harness(), p=t.page
  const q={id:'mine',status:'OUTCOME_UNKNOWN'}
  t.onQuote=o=>{q.idempotencyKey=o.data.idempotencyKey;t.session.quotes=[q];return {fail:true}}
  t.onCheck=()=>({statusCode:404,data:{}})
  p.confirmVehicle(); await p.requestQuote(); await p.refresh()
  const checks=()=>t.log.filter(([m,s])=>m==='POST'&&s.endsWith('/check-result'))
  assert.equal(checks().length,0); assert.equal(p.data.quote.id,'mine')
  await Promise.all([p.checkQuoteResult(),p.checkQuoteResult()])
  assert.equal(checks().length,1); assert.equal(p.data.quoteUncertain,true)
  t.onCheck=()=>{q.status='QUOTED';q.supplierQuoteRef='FIXTURE-ledger';return {statusCode:200,data:q}}
  await p.checkQuoteResult()
  assert.deepEqual(checks().map(x=>x[1]),Array(2).fill('/sessions/s-test/quotes/mine/check-result'))
  assert.equal(t.posts(),1); assert.equal(p.data.quoteUncertain,false)
  assert.equal(p.data.quote.reference.supplierQuoteRef,'FIXTURE-ledger')
})
test('查状态不能按其他设备留下的PROCESSING记录调用原单接口',async()=>{
  const t=harness(),p=t.page
  t.onQuote=()=>{t.session.quotes=[{id:'other',idempotencyKey:'other-key',status:'PROCESSING'}];return {fail:true}}
  p.confirmVehicle(); await p.requestQuote(); await p.checkQuoteResult()
  assert.equal(p.data.quoteUncertain,true); assert.equal(t.posts(),1)
  assert.ok(!t.log.some(([m,s])=>m==='POST' && s.endsWith('/check-result')))
})
