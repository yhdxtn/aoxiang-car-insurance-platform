import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationCheck, unsavedIntegration } from '../src/integration-check.js';
function fixture(kind) {
  const ctx = { token: 'fixture', allowed: true }, asks = [], calls = [], shown = [], busy = [];
  let consent = true;
  const ctl = createIntegrationCheck(kind, {
    context: () => ({...ctx}), confirm(text) { asks.push(text); return consent; },
    post: (...args) => new Promise((resolve,reject) => calls.push({args, resolve, reject})),
    setBusy: v => busy.push(v), show: v => shown.push(v),
  });
  return {ctx, asks, calls, shown, busy, ...ctl, consent: v => {consent=v;}};
}
test('保存状态分别检查 URL / 模型 / 新密钥 / 清除；从不需要读回密钥', () => {
  const saved = {baseUrl:'fixture', model:'test-model', apiKeyConfigured:true};
  const form = {baseUrl:'fixture', model:'test-model', apiKey:'', clearApiKey:false};
  assert.equal(unsavedIntegration(form, saved),false);
  for (const patch of [{baseUrl:''},{model:'changed'},{apiKey:'not-a-real-key'},{clearApiKey:true}]) {
    assert.equal(unsavedIntegration({...form,...patch},saved),true);
  }
});
for(const kind of ['ai','ocr']) {
  test(kind+'：先确认使用内置样本，一次只发空请求；未确认、编辑中不会发送',async()=>{
    const d=fixture(kind);
    assert.equal(d.calls.length,0);
    d.ctx.allowed=false; await d.run(); assert.equal(d.asks.length,0);
    d.ctx.allowed=true; d.consent(false); await d.run();
    assert.equal(d.calls.length,0);
    assert.match(d.asks[0],kind==='ai'?/内置测试文本/:/内置测试图/);
    assert.match(d.asks[0],/一次模型调用/); assert.match(d.asks[0],/不发送客户资料/); assert.match(d.asks[0],/不向保险公司报价/);
    d.consent(true);
    const first=d.run();await d.run();
    assert.equal(d.calls.length,1);assert.equal(d.asks.length,2);
    assert.deepEqual(d.calls[0].args.slice(0,2),['/settings/integrations/'+kind+'/check',{}]);
    d.calls[0].resolve({status:'VERIFIED',message:'arbitrary sensitive text'}); await first;
    assert.deepEqual(d.busy,[true,false]);assert.equal(d.shown.at(-1).status,'VERIFIED');
    assert.match(d.shown.at(-1).text,/本次测试通过/);assert.doesNotMatch(d.shown.at(-1).text,/arbitrary|报价成功/);
  });
}
test('仅 VERIFIED 是成功，上游文本和异常不作为提示回显',async()=>{
  for(const value of ['NOT_CONFIGURED','NOT_VERIFIED','UNAVAILABLE','SUCCESS',{},'throw']) {
    const d=fixture('ocr'), p=d.run(), privateText='fixture must not display';
    value==='throw'?d.calls[0].reject(Error(privateText)):d.calls[0].resolve({status:value,message:privateText});
    await p;const result=d.shown.at(-1);
    assert.notEqual(result.status,'VERIFIED');assert.doesNotMatch(result.text,/本次测试通过|fixture/);
  }
});
test('修改后又改回、切登录或离开页面均忽略迟到的成功；不会自动补测',async()=>{
  for(const change of ['edit-and-revert','login','navigate']) {
    const d=fixture('ai'), p=d.run();
    if(change==='edit-and-revert') {d.ctx.allowed=false;d.invalidate();d.ctx.allowed=true;d.invalidate();await d.run();}
    if(change==='login')d.ctx.token='different-fixture';
    if(change==='navigate')d.dispose();
    d.calls[0].resolve({status:'VERIFIED'});await p;
    assert.ok(d.shown.every(v=>v===null));assert.equal(d.calls.length,1);
  }
});
test('限流或旧版后端缺少入口时，提示原因且不重发', async () => {
  for (const [status, note] of [[429,/一分钟/], [404,/前后端版本/], [405,/前后端版本/]]) {
    const f = fixture('ai'), pending = f.run();
    f.calls[0].reject(Object.assign(new Error('private'), {status})); await pending;
    assert.equal(f.shown.at(-1).status,'UNAVAILABLE');
    assert.match(f.shown.at(-1).text,note); assert.equal(f.calls.length,1);
  }
});
