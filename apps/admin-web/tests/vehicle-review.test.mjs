import test from 'node:test';
import assert from 'node:assert/strict';
import { createVehicleReview } from '../../shared/vehicle-review.mjs';

test('识别快照只来自已核对表单；同版本并发变化需手工重新载入，不能沿用旧标记', async () => {
  const writes = [], notes = [], sid = 's1';
  let conflict = true;
  const review = createVehicleReview({identity:() => ({sid, token:'A'}), blocked: x => notes.push(x), tell: assert.fail,
    get:async () => ({id:sid,vehicleRevision:0,pendingOcrDraftCount:2}),
    put:async (_,body) => { writes.push(body); if (conflict) throw Object.assign(new Error(),{status:409,code:'OCR_DRAFTS_CHANGED'}); return {id:sid}; }});
  const first = {fileId:'a',reviewMark:'1'}, newer = {fileId:'a',reviewMark:'2'}, other = {fileId:'b',reviewMark:'3'};
  review.open(0); review.remember([first]);
  await review.save({reviewedOcrDrafts:[other]}); await review.save({});
  assert.deepEqual(writes, [{expectedVehicleRevision:0,reviewedOcrDrafts:[first]}]);
  assert.equal(notes.at(-1), true);
  const detail = await review.reload();
  review.clear(); review.open(detail.vehicleRevision);
  review.remember([newer,other]); review.remember([other]); conflict = false;
  assert.deepEqual(await review.save({}), {id:sid});
  assert.deepEqual(writes[1].reviewedOcrDrafts, [newer,other]);
  review.clear(); review.open(0); await review.save({}); assert.ok(!('reviewedOcrDrafts' in writes[2]));
});

test('保存用打开表单时的版本（包括0）；409保留手工稿，只有明确重载才GET，不自动再PUT', async () => {
  const ctx = { token:'mock', sid:'s1', vehicleRevision:0 };
  const calls = [], blocked = [], fields = { plateNo:'sample', expectedVehicleRevision:999 };
  const review = createVehicleReview({ identity:() => ctx, blocked:b => blocked.push(b), tell:assert.fail,
    put:async (path, body) => { calls.push(['PUT', path, body]); if (body.expectedVehicleRevision === 0)
      throw Object.assign(new Error('conflict'), { status:409, code:'VEHICLE_REVISION_CHANGED' }); return {id:'s1'}; },
    get:async path => { calls.push(['GET', path]); return { id:'s1', vehicleRevision:2, vehicle:{plateNo:'on-server'} }; } });
  review.open(ctx.vehicleRevision);
  ctx.vehicleRevision = 2; // another browser saved, then the session detail poll changed
  assert.equal(await review.save(fields), undefined);
  assert.deepEqual(blocked, [false, true]);
  assert.deepEqual(calls, [['PUT', '/sessions/s1/vehicle', {plateNo:'sample',expectedVehicleRevision:0}]]);
  await review.save(fields);
  assert.equal(calls.length, 1);
  assert.equal(fields.plateNo, 'sample');
  const newer = await review.reload();
  assert.deepEqual(calls[1], ['GET','/sessions/s1']);
  review.clear(); review.open(newer.vehicleRevision);
  assert.equal(calls.length, 2);
  assert.deepEqual(await review.save({ plateNo:'explicit-new-confirm' }), {id:'s1'});
  assert.deepEqual(calls[2][2], { plateNo:'explicit-new-confirm', expectedVehicleRevision:2 });
});
test('缺少版本不允许盲写；切登录或关闭再开同一会话，延迟读取不覆盖新表单', async () => {
  const ctx = {sid:'s1', token:'A'}, blocked = [];
  let finish;
  const review = createVehicleReview({identity:() => ctx, blocked:x => blocked.push(x), tell:assert.fail,
    get:() => new Promise(r => { finish = r; }), put:assert.fail});
  review.open(undefined); await review.save({});
  assert.deepEqual(blocked, [true]);
  let p = review.reload(); ctx.token = 'B'; finish({id:'s1',vehicleRevision:1}); assert.equal(await p,undefined);
  review.open(-1); p = review.reload(); review.clear(); review.open(2);
  finish({id:'s1',vehicleRevision:1}); assert.equal(await p,undefined);
  assert.equal(review.revision(), 2);
});
test('网络超时或其他409不当作版本冲突，不自动重试', async () => {
  let writes = 0; const notes = [], blocked = [];
  const review = createVehicleReview({identity:() => ({sid:'s1',token:'A'}), blocked:x => blocked.push(x), tell:x => notes.push(x),
    get:assert.fail, put:async () => { writes++; throw Object.assign(new Error('current failure'), {status:409,code:'OTHER'}); } });
  review.open(1); await review.save({});
  assert.equal(writes,1); assert.deepEqual(blocked,[false]); assert.deepEqual(notes,['current failure']);
});
