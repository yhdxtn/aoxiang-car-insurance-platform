const test = require('node:test')
const assert = require('node:assert/strict')
const api = require('../utils/api')
const origins = require('../api-origins')
const live = {mode:'live',allowDemoLogin:false}
const flush = () => new Promise(r => setImmediate(r))
function sandbox(t, env) {
  const old = origins[env], oldWx = global.wx
  const oldShared = origins.sharedOnly[env]
  origins.sharedOnly[env] = false // Standalone gate fixture.
  t.after(() => { origins.sharedOnly[env] = oldShared })
  origins[env] = 'https://mobile.qa-only.invaliddomain.net' // transport is stubbed, never networked
  const calls = [], state = { env, token:'synthetic-local-token', loginCalls:0 }
  const capture = kind => o => {calls.push({kind,o});return {}}
  global.wx = {
    getAccountInfoSync: () => ({miniProgram:{envVersion:state.env}}),
    getStorageSync:k=>k==='tk.token'?{value:state.token,backendMode:'standalone',env,base:'https://mobile.qa-only.invaliddomain.net/api/v1'}:'',
    request:capture('request'),uploadFile:capture('upload'),downloadFile:capture('download'),
    login(o){state.loginCalls++;o.success({code:'synthetic-local-code'})},
  }
  t.after(()=>{api.retireReleaseProbes();origins[env]=old;global.wx=oldWx})
  function onlyProbe(index=0) {
    const {o,kind}=calls[index]
    assert.equal(kind,'request');assert.equal(o.method,'GET')
    assert.equal(o.url,origins[env]+'/api/v1/public/config')
    assert.equal(o.data,undefined); assert.deepEqual(o.header,{'Cache-Control':'no-cache'})
    return o
  }
  const wave=()=>[
    api.get('/public/config',false), api.get('/auth/me'),
    api.request('POST','/auth/wechat',{code:'synthetic-local-code',phone:'fixture-phone'},false),
    api.upload('s',{path:'wxfile://fixture'},'AUTO','CHAT'), api.download('f'),
  ]
  return {calls,state,onlyProbe,wave}
}
for(const env of ['trial','release']) test(env+'冷启动共享一次匿名探测，demo/不完整配置/网络失败，零业务请求',async t=>{
  const f=sandbox(t,env)
  for(const value of [{mode:'demo',allowDemoLogin:false},{mode:'live',allowDemoLogin:true},{mode:'live'},{mode:'live',allowDemoLogin:'false'},null,'<html>','http-503','offline']){
    f.calls.length=0
    const results=Promise.allSettled(f.wave())
    assert.equal(f.calls.length,1); const p=f.onlyProbe()
    if(value==='offline')p.fail({errMsg:'request:fail timeout'})
    else p.success({statusCode:value==='http-503'?503:200,data:value})
    assert.ok((await results).every(r=>r.status==='rejected'&&['LIVE_CONFIG_UNVERIFIED','BACKEND_MODE_MISMATCH'].includes(r.reason.code)))
    assert.equal(f.calls.length,1)
  }
})
test('live且明确禁用demo才发送；曾成功过不构成永久许可；切换账号禁止发旧请求',async t=>{
  const f=sandbox(t,'trial')
  let results=Promise.allSettled(f.wave()); f.onlyProbe().success({statusCode:200,data:live})
  await flush()
  assert.equal(f.calls.length,5)
  assert.deepEqual(f.calls.slice(1).map(c=>c.kind),['request','request','upload','download'])
  for(const {kind,o} of f.calls.slice(1)) {
    if(o.url.endsWith('/auth/wechat')) assert.equal(o.header.Authorization,undefined)
    else assert.equal(o.header.Authorization,'Bearer synthetic-local-token')
    o.success({statusCode:200,data:kind==='upload'?JSON.stringify({id:'f'}):{},tempFilePath:'wxfile://fixture'})
  }
  assert.ok((await results).every(r=>r.status==='fulfilled'))
  f.calls.length=0
  const stopped=api.get('/auth/me'); f.onlyProbe().success({statusCode:200,data:{mode:'demo',allowDemoLogin:true}})
  await assert.rejects(stopped,{code:'BACKEND_MODE_MISMATCH'}); assert.equal(f.calls.length,1)
  f.calls.length=0
  const upload=api.upload('s',{path:'wxfile://fixture'},'AUTO','WEB'); f.state.token='other'
  f.onlyProbe().success({statusCode:200,data:live}); await assert.rejects(upload,{code:'AUTH_CHANGED'});assert.equal(f.calls.length,1)
})
test('登录页未通过校验时不领取微信code；领取后若切到demo也不发送；演示账号直调被拒',async t=>{
  const f=sandbox(t,'release'); let spec
  const oldApp=global.getApp;global.getApp=()=>({globalData:{inviteCode:''}});t.after(()=>{global.getApp=oldApp})
  const oldPage=global.Page; global.Page=p=>{spec=p};t.after(()=>{global.Page=oldPage})
  delete require.cache[require.resolve('../pages/login/index')];require('../pages/login/index')
  const page={...spec,data:{...spec.data,agreed:true},setData(v){Object.assign(this.data,v)}}
  let run=page.login(); f.onlyProbe().success({statusCode:200,data:{mode:'demo',allowDemoLogin:true}})
  await run;assert.equal(f.state.loginCalls,0);assert.equal(f.calls.length,1)
  f.calls.length=0
  run=page.login();f.onlyProbe().success({statusCode:200,data:live});await flush()
  assert.equal(f.state.loginCalls,1);f.onlyProbe(1).success({statusCode:200,data:{mode:'demo',allowDemoLogin:true}})
  await run;assert.equal(f.calls.length,2);assert.match(page.data.error,/校验/)
  await assert.rejects(api.request('POST','/auth/login',{username:'fixture',password:'fixture'},false),{code:'DEMO_LOGIN_DISABLED'})
  assert.equal(f.calls.length,2)
})
test('已有登录的体验版 App.onLaunch + 首页并发，在失败前后都只见匿名配置',async t=>{
  const f=sandbox(t,'trial'); let app
  const old=global.App;global.App=a=>{app=a};t.after(()=>{global.App=old})
  delete require.cache[require.resolve('../app')];require('../app')
  app.onLaunch({query:{}})
  const home=api.get('/sessions?page=1&size=3')
  assert.equal(f.calls.length,1)
  f.onlyProbe().success({statusCode:200,data:{mode:'demo',allowDemoLogin:true}})
  await assert.rejects(home,{code:'BACKEND_MODE_MISMATCH'});await flush()
  assert.equal(f.calls.length,1);assert.equal(app.globalData.config,null);assert.equal(app.globalData.profileCache,null)
})
test('发布版的公开配置路由永不携带认证或附加参数，即使误用私有get',async t=>{
  const f=sandbox(t,'release')
  const value=api.get('/public/config')
  f.onlyProbe().success({statusCode:200,data:live});assert.deepEqual(await value,live)
  for(const path of ['/public/config','/public/config?debug=fixture'])
    await assert.rejects(api.request('POST',path,{private:'fixture'},false),{code:'LIVE_CONFIG_UNVERIFIED'})
  assert.equal(f.calls.length,1)
})
test('退到后台/切换发布 origin 后，滞后成功的预检不能放行业务',async t=>{
  const f=sandbox(t,'release')
  const first=api.download('f');const stale=f.onlyProbe()
  api.retireReleaseProbes();const next=api.get('/auth/me');const fresh=f.onlyProbe(1)
  stale.success({statusCode:200,data:live});await assert.rejects(first,{code:'LIVE_CONFIG_UNVERIFIED'})
  origins.release='https://other.qa-only.invaliddomain.net'
  fresh.success({statusCode:200,data:live});await assert.rejects(next,{code:'LIVE_CONFIG_UNVERIFIED'})
  assert.equal(f.calls.length,2)
})
