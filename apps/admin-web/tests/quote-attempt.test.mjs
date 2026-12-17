import test from 'node:test'
import assert from 'node:assert/strict'
import {checkOriginalResult, reconcileAttempt, submitReviewedQuote} from '../../shared/quote-attempt.mjs'
function setup() {
  const mem = new Map()
  const storage = {getItem:k=>mem.get(k)??null, setItem:(k,v)=>mem.set(k,v), removeItem:k=>mem.delete(k)}
  const input={platformCode:'TAIKANG', plan:'STANDARD', vehicleRevision:2}
  return {sid:'s',storage,input,newKey:()=>'original', confirmRetry:()=>false,
    read:async()=>({id:'s',quotes:[]}),send:async()=>{throw Object.assign(new Error('timeout'),{status:0})}}
}
const row=(key,status,id='quote')=>({id,idempotencyKey:key,status})
test('manual status check uses only the identified receipt endpoint, even when unsupported', async()=>{
  const calls=[]
  await assert.rejects(checkOriginalResult('sid',row('key','OUTCOME_UNKNOWN','qid'),async path=>{calls.push(path);throw new Error('404')},async()=>calls.push('read')),/404/)
  assert.deepEqual(calls,['/sessions/sid/quotes/qid/check-result','read'])
  await checkOriginalResult('sid',row('key','QUOTED','qid'),()=>assert.fail('no write'),async()=>calls.push('read'))
  assert.equal(calls.length,3)
})
test('lost reply matches its own quote, not a different successful quote, using only GET',async()=>{
  const ops=setup(), calls=[]
  ops.send=async b=>{calls.push(b.idempotencyKey); throw new Error('lost')}
  ops.read=async()=>{calls.push('GET');return {id:'s',quotes:[row('other','QUOTED','old'),row('original','PROCESSING')]}}
  assert.equal((await submitReviewedQuote(ops)).status,'PROCESSING')
  assert.deepEqual(calls,['original','GET'])
  reconcileAttempt(ops.storage,{id:'s',quotes:[row('other','QUOTED')]})
  assert.ok(ops.storage.getItem('tk-quote-s'))
  ops.read=async()=>{calls.push('GET');return {id:'s',quotes:[row('original','QUOTED')]}}
  assert.equal((await submitReviewedQuote(ops)).status,'QUOTED')
  assert.deepEqual(calls,['original','GET','GET'])
  assert.equal(ops.storage.getItem('tk-quote-s'),null)
})
test('409 references an existing different-key quote; correlation survives reload',async()=>{
  const ops=setup()
  ops.send=async()=>{throw Object.assign(new Error('pending'),{status:409,code:'QUOTE_STATE_PENDING',existingQuoteId:'existing'})}
  ops.read=async()=>({id:'s',quotes:[row('old','QUOTED','unrelated'),row('other','OUTCOME_UNKNOWN','existing')]})
  assert.equal((await submitReviewedQuote(ops)).id,'existing')
  assert.ok(ops.storage.getItem('tk-quote-s'))
  assert.equal(reconcileAttempt(ops.storage,{id:'s',quotes:[row('other','FAILED','existing')]}).id,'existing')
  assert.equal(ops.storage.getItem('tk-quote-s'),null)
})
test('missing original requires a successful lookup plus explicit approval, same revision and key',async()=>{
  const ops=setup()
  await assert.rejects(submitReviewedQuote(ops),/确认原报价/)
  ops.send=()=>assert.fail('must not send')
  await assert.rejects(submitReviewedQuote(ops),/未再次提交/)
  await assert.rejects(submitReviewedQuote({...ops,input:{...ops.input,vehicleRevision:3},confirmRetry:()=>true}),/不能更换/)
  await assert.rejects(submitReviewedQuote({...ops,read:async()=>{throw new Error('offline')},confirmRetry:()=>true}),/offline/)
  const r=await submitReviewedQuote({...ops,confirmRetry:()=>true,send:async b=>{assert.equal(b.idempotencyKey,'original');return row('original','QUOTED')}})
  assert.equal(r.status,'QUOTED')
})
test('server version rejection requires review; free-text notes not persisted',async()=>{
  const ops=setup();ops.input.manualNote='synthetic private note'
  ops.send=async()=>{assert.ok(!ops.storage.getItem('tk-quote-s').includes('synthetic private note'));throw Object.assign(new Error('review'),{status:409,code:'VEHICLE_REVISION_CHANGED'})}
  await assert.rejects(submitReviewedQuote(ops),/review/)
  assert.equal(ops.storage.getItem('tk-quote-s'),null)
})
