import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOcrRecovery, hasPendingOcr, mergeRecovered } from '../../shared/ocr-recovery.mjs';

const doc = (fileId, vehicle, reviewFields = []) => ({ fileId, vehicle, reviewFields, status: 'RECOGNIZED' });
const docs = [doc('a', { engineNo: 'first', plateNo: 'fixture-A', address: 'uncertain' }, ['address', 'notAField']),
  doc('b', { engineNo: 'second', plateNo: 'fixture-B' }), doc('a', { engineNo: 'duplicate' }),
  { fileId: 'manual', status: 'MANUAL_REQUIRED', vehicle: { engineNo: 'not-clear' } }];
function desk() {
  const ctx = { sid: 'sid-A', token: 'login-A', allowed: true, revision: 0 };
  const calls = [], applied = [], notes = [], busy = [];
  const ctl = createOcrRecovery({ context: () => ({ ...ctx }), busy: state => busy.push(state),
    get: (url, opt) => new Promise((resolve, reject) => calls.push({ url, opt, resolve, reject })),
    apply: items => applied.push(items), tell: text => notes.push(text) });
  return { ctx, calls, applied, notes, busy, ...ctl };
}
test('没有正数计数则不显示；查看会话不取草稿，明确点击只发一次 GET', async () => {
  assert.equal(hasPendingOcr({ pendingOcrDraftCount: 2 }), true);
  for (const count of [undefined, 0, -1, 0.7, '2']) assert.equal(hasPendingOcr({ pendingOcrDraftCount: count }), false);
  const d = desk();
  assert.equal(d.calls.length, 0);
  d.ctx.allowed = false; await d.recover();
  d.ctx.allowed = true; d.ctx.token = null; await d.recover();
  assert.equal(d.calls.length, 0);
  d.ctx.token = 'login'; const loading = d.recover(); await d.recover();
  assert.deepEqual(d.calls.map(c => c.url), ['/sessions/sid-A/ocr-drafts']);
  d.calls[0].resolve({ vehicleRevision: 0, items: docs }); await loading;
  assert.deepEqual(d.applied, [docs.slice(0, 2)]);
  assert.deepEqual(d.busy, [true, false]);
});
test('多图恢复不覆盖人工清空的草稿，图间冲突待裁决，模糊字段只提示中文名', () => {
  const draft = { engineNo: '' }, saved = {}, touched = new Set(['engineNo']);
  const result = mergeRecovered(docs.slice(0, 2), draft, saved, {}, touched);
  assert.deepEqual(result, { fields: { engineNo: '', plateNo: 'fixture-A' },
    conflicts: { engineNo: ['first', 'second'], plateNo: ['fixture-B'] }, reviewFields: ['address'] });
  assert.deepEqual(draft, { engineNo: '' }); assert.deepEqual(saved, {});
});
test('迟到结果：切换会话、换登录、权限被收回、资料版本变更时一律不展示草稿', async () => {
  for (const change of [{sid: 'sid-B'}, {token: 'login-B'}, {allowed: false}, {revision: 1}, {formRevision: 1}]) {
    const d = desk(), pending = d.recover();
    Object.assign(d.ctx, change);
    d.calls[0].resolve({ vehicleRevision: 0, items: docs }); await pending;
    assert.deepEqual(d.applied, []);
  }
  const d = desk(), pending = d.recover();
  d.calls[0].resolve({vehicleRevision: 1, items: docs}); await pending;
  assert.equal(d.applied.length, 0); assert.match(d.notes[0], /版本已变更/);
});
test('关闭/离开后即使切回同一会话，旧请求也不能写草稿或清除新请求状态', async () => {
  const d = desk(), before = d.recover(); d.cancel(); const after = d.recover();
  assert.equal(d.calls[0].opt.signal.aborted, true);
  d.calls[0].resolve({ vehicleRevision: 0, items: docs }); await before;
  assert.deepEqual(d.applied, []); assert.deepEqual(d.busy, [true, false, true]);
  d.calls[1].resolve({ vehicleRevision: 0, items: [] }); await after;
  assert.deepEqual(d.applied, []); assert.match(d.notes[0], /没有可恢复/);
  const failed = d.recover(); d.calls[2].reject(new Error('sensitive mock detail')); await failed;
  assert.deepEqual(d.applied, []); assert.doesNotMatch(d.notes[1], /sensitive/);
});
