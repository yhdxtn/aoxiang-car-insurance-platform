import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { computed, effectScope, nextTick, ref, watch } from 'vue';
import * as auth from '../src/shared220.js';
import * as personal from '../../shared/shared220-personal.mjs';

const user = {
  principalType: 'TENANT_USER', userId: 'self', tenant: { id: 'current' },
  workbenchCustomer: true, roleAssignments: [], enabledFeatures: [],
};
const config = {
  backendMode: 'shared220', miniContract: 'shared220-v1', readOnly: false,
  quoteOnlyAvailable: true, workbenchQuoteAvailable: true,
  ocrAvailable: true, documentEvidenceAvailable: true,
};
const base = '/shared220/quote-only/taikang/web-quotes';
const source = await readFile(new URL('../src/views/Shared220TaikangQuote.vue', import.meta.url), 'utf8');

test('本人入口严格依赖协议、写入、纯报价和工作台开关，不开放员工能力', () => {
  const items = (flags) => auth.sharedMenuForConfig(user, flags);
  assert.deepEqual(items(config).map(({ id }) => id), ['dashboard', 'taikang-quote', 'myQuotes', 'myOrders']);
  assert.match(items(config).find(({ id }) => id === 'myOrders').label, /近90日/);
  assert.equal(auth.canUseSharedTaikangQuote(user, true), false);
  assert.equal(auth.canUseSharedOcr(user, true), false);
  assert.throws(() => auth.sharedListPath(user, 'taikang-quote'));
  for (const key of ['backendMode', 'miniContract', 'readOnly', 'quoteOnlyAvailable', 'workbenchQuoteAvailable']) {
    for (const value of [undefined, null, 'true', 'false', !config[key]]) {
      const flags = { ...config, [key]: value };
      assert.equal(items(flags).some(({ id }) => id === 'taikang-quote'), false);
      assert.equal(personal.canUseWorkbenchDocuments(user, flags), false);
    }
  }
  assert.equal(personal.canUseWorkbenchDocuments(user, config), true);
  for (const key of ['ocrAvailable', 'documentEvidenceAvailable'])
    for (const value of [undefined, false, 'true'])
      assert.equal(personal.canUseWorkbenchDocuments(user, { ...config, [key]: value }), false);
});

// Execute the component's own setup and watchers with in-memory API functions. No fetch or DOM.
function setup(t, { flags = config, workspaces = [{ id: 'only', name: 'hidden' }], failPrepare = false } = {}) {
  const scope = effectScope();
  t.after(() => scope.stop());
  const calls = [], confirmations = [], answers = [], markers = new Map();
  let mounted, sequence = 0;
  const context = {
    ...auth, ...personal, computed, nextTick, ref, watch,
    defineProps: () => ({ user, sharedConfig: flags, ...flags }),
    onMounted: (fn) => { mounted = fn; }, onBeforeUnmount: () => {},
    sessionStorage: { setItem: (k, v) => markers.set(k, v), getItem: (k) => markers.get(k),
      removeItem: (k) => markers.delete(k) },
    confirm: (question) => { confirmations.push(question); return answers.shift() === true; },
    uid: () => 'synthetic-' + (++sequence),
    async get(path) {
      calls.push({ method: 'GET', path });
      if (path === base + '/organizations') return workspaces;
      if (path === base + '/accounts?organizationId=only')
        return [{ id: 'authorized', accountCode: 'masked', loginStatus: 'READY', configurationState: 'ACTIVE' }];
      if ([base + '?organizationId=only', base + '/drafts?organizationId=only'].includes(path)) return [];
      if (path.startsWith(base + '/idempotency/')) throw Object.assign(new Error('unknown'), { status: 404 });
      throw new Error('unexpected path');
    },
    async post(path, body) {
      calls.push({ method: 'POST', path, body });
      if (path === base + '/drafts/synthetic-1')
        return { id: 'synthetic-1', organizationId: 'only', version: body.expectedVersion + 1,
          fields: { ...body.fields }, mode: body.mode };
      if (path === base) {
        if (failPrepare) throw new Error('unknown');
        return { id: 'original', mode: body.mode, version: 4, status: 'WAITING_WEB_COVERAGE' };
      }
      if (path === base + '/original/coverage') return { id: 'original', status: 'QUOTING' };
      throw new Error('unexpected path');
    },
  };
  const code = source.split('<script setup>')[1].split('</script>')[0].replace(/^import .*;$/gm, '');
  const ui = scope.run(() => runInNewContext(code + '\n({ reviewed, form, organizations, accounts, enabled, ' +
    'archiveEnabled, ocrEnabled, eligibleToStart, saveDraft, beginPreparation, submitCoverage, uncertain, error })', context));
  return {
    ui, calls, confirmations, answers, writes: () => calls.filter((call) => call.method === 'POST'),
    async mount() { await mounted(); await nextTick(); await new Promise((resolve) => setImmediate(resolve)); },
  };
}

test('关闭时零请求；拒绝多个工作台；无归档开关不回退到旧识别接口', async (t) => {
  const closed = setup(t, { flags: { ...config, readOnly: true } });
  await closed.mount();
  assert.equal(closed.ui.enabled.value, false);
  assert.equal(closed.calls.length, 0);
  const invalid = setup(t, { workspaces: [{ id: 'a' }, { id: 'b' }] });
  await invalid.mount();
  assert.match(invalid.ui.error.value, /唯一/);
  assert.equal(invalid.calls.length, 1);
  const noOcr = setup(t, { flags: { ...config, documentEvidenceAvailable: false } });
  await noOcr.mount();
  assert.equal(noOcr.ui.ocrEnabled.value, false);
  assert.equal(noOcr.ui.archiveEnabled.value, false);
  assert.ok(noOcr.calls.every(({ path }) => path.startsWith(base)));
  assert.match(source, /else if \(!personal.value && !archiveEnabled.value\)/);
  assert.match(source, /v-if="!personal">授权组织/);
});

test('本人单交：只保存、改动后重新核对，建原单和按目录计算分别明确确认', async (t) => {
  const { ui, mount, answers, confirmations, writes, calls } = setup(t);
  await mount();
  assert.equal(ui.archiveEnabled.value, true);
  assert.equal(ui.organizations.value[0].name, undefined);
  assert.equal(ui.accounts.value[0].accountCode, 'masked');
  ui.form.value.mode = 'COMPULSORY';
  ui.form.value.licenseNo = 'synthetic';
  ui.reviewed.value = true;
  assert.ok(!ui.eligibleToStart());
  ui.form.value.licenseNo = 'edited';
  assert.equal(ui.reviewed.value, false);
  await ui.saveDraft();
  await ui.beginPreparation();
  assert.equal(confirmations.length, 0);
  assert.equal(writes().length, 1);
  ui.reviewed.value = true;
  answers.push(false, true, false, true);
  await ui.beginPreparation();
  assert.equal(writes().length, 1);
  await ui.beginPreparation();
  assert.equal(writes().length, 2);
  const prep = writes()[1];
  assert.equal(prep.path, base);
  assert.equal(prep.body.draftId, 'synthetic-1');
  assert.equal(prep.body.expectedVehicleRevision, 1);
  assert.equal(prep.body.organizationId, 'only');
  assert.equal(prep.body.accountId, 'authorized');
  assert.equal(prep.body.mode, 'COMPULSORY');
  assert.equal(prep.body.confirmed && prep.body.confirmSupplierOriginalOrder, true);
  assert.equal('tenantId' in prep.body || 'userId' in prep.body, false);
  await ui.submitCoverage();
  assert.equal(writes().length, 2);
  await ui.submitCoverage();
  assert.equal(writes().length, 3);
  const quote = writes()[2];
  assert.equal(quote.path, base + '/original/coverage');
  assert.equal(quote.body.expectedVersion, 4);
  assert.equal(quote.body.changes, '动作:/model\n险种为:\n交强险:是');
  assert.notEqual(quote.body.idempotencyKey, prep.body.idempotencyKey);
  assert.ok(calls.every(({ path }) => path.startsWith(base)));
});

test('本人建原单结果未知仅按幂等键查询，不再 POST', async (t) => {
  const { ui, mount, answers, writes, calls } = setup(t, { failPrepare: true });
  await mount();
  ui.form.value.mode = 'COMPULSORY';
  ui.form.value.licenseNo = 'synthetic';
  await ui.saveDraft();
  ui.reviewed.value = true;
  answers.push(true);
  await ui.beginPreparation();
  const key = writes()[1].body.idempotencyKey;
  assert.equal(ui.uncertain.value.key, key);
  await ui.beginPreparation(key);
  assert.equal(writes().length, 2);
  assert.equal(calls.at(-1).path, base + '/idempotency/' + key);
  assert.equal(calls.at(-1).method, 'GET');
});
