import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  menu,
  buildQuoteInput,
  catalogOffChoice,
  catalogRowKind,
  catalogRowOptions,
  coverageDetails,
  maySaveAndRequote,
  modelResolutionAllowed,
  nextOrderStates,
  policyError,
  preparedCatalogInput,
  rememberModelResolution,
  money,
  orderAmount,
  orderStateOptions,
  savedRequoteContextMatches,
} from '../src/domain.js';
test('finance has financial read access but no account administration or channel credential controls', () => {
  const visible = menu.filter((i) => i.roles.includes('FINANCE')).map((i) => i.id);
  assert.ok(visible.includes('finance'));
  assert.ok(visible.includes('points'));
  assert.ok(!visible.includes('users'));
  assert.ok(!visible.includes('taikang'));
  assert.ok(!visible.includes('audit'));
});
test('terminal orders cannot be reopened by the UI', () => {
  assert.deepEqual(nextOrderStates('COMPLETED'), []);
  assert.deepEqual(nextOrderStates('CANCELLED'), []);
  assert.deepEqual(nextOrderStates('PENDING_REVIEW'), ['PROCESSING', 'CANCELLED']);
});
test('agent and administrator have access to the quote desk, finance does not', () => {
  const quoteDesk = menu.find((item) => item.id === 'quote');
  assert.ok(quoteDesk);
  assert.deepEqual(quoteDesk.roles, ['ADMIN', 'AGENT']);
});
const parent = {
  rate: '5',
  vehicleType: 'CAR',
  effectiveFrom: '2026-01-01',
  effectiveTo: '2026-12-31',
};
const valid = {
  title: '已确认政策',
  content: '规则',
  orgId: 'child',
  rate: '4',
  vehicleType: 'CAR',
  effectiveFrom: '2026-05-01',
  effectiveTo: '2026-06-01',
};
test('child policy cannot exceed parent rate, vehicle type or validity', () => {
  assert.equal(policyError(valid, parent), '');
  assert.match(policyError({ ...valid, rate: '6' }, parent), /超过/);
  assert.match(policyError({ ...valid, vehicleType: 'TRUCK' }, parent), /车辆类型/);
  assert.match(policyError({ ...valid, effectiveTo: '' }, parent), /有效期/);
  assert.match(policyError({ ...valid, effectiveFrom: '2025-12-31' }, parent), /早于/);
});
test('missing and invalid commission rules are not silently treated as zero', () => {
  assert.ok(policyError({ ...valid, rate: '' }, parent));
  assert.ok(policyError({ ...valid, rate: 'garbage' }, parent));
  assert.ok(policyError({ ...valid, rate: '-1' }, parent));
  assert.ok(policyError({ ...valid, rate: '100.01' }, parent));
});
test('money display handles missing quotes explicitly', () => {
  assert.equal(money(undefined), '—');
  assert.equal(money('1256.80'), '1,256.80');
});

test('quote desk sends the separately selected passenger coverage and zeros hidden compulsory-only fields', () => {
  assert.deepEqual(
    buildQuoteInput({
      platformCode: 'TAIKANG',
      plan: 'FULL',
      thirdPartyAmount: '3000000',
      driverAmount: '10000',
      passengerAmount: '20000',
      medicalAmount: '300000',
    }),
    {
      platformCode: 'TAIKANG',
      plan: 'FULL',
      thirdPartyAmount: '3000000',
      driverAmount: '10000',
      passengerAmount: '20000',
      medicalAmount: '300000',
    },
  );
  assert.deepEqual(
    buildQuoteInput({ plan: 'COMPULSORY', thirdPartyAmount: '3000000', passengerAmount: '20000' }),
    {
      platformCode: '',
      plan: 'COMPULSORY',
      thirdPartyAmount: '0',
      driverAmount: '0',
      passengerAmount: '0',
      medicalAmount: '0',
    },
  );
});

test('catalog additions are forwarded only when explicitly selected, never invented by legacy plans', () => {
  const base = { platformCode: 'TAIKANG', plan: 'FULL', thirdPartyAmount: '3000000' };
  assert.ok(!('additionalCovers' in buildQuoteInput(base)));
  assert.deepEqual(buildQuoteInput({ ...base, additionalCovers: {} }).additionalCovers, {});
  assert.deepEqual(buildQuoteInput({ ...base, additionalCovers: { '205': '关', '74': '2次' } }).additionalCovers,
    { '205': '关', '74': '2次' });
});

const option = (label, value) => ({ label, value });
const row = (code, options = [], extras = {}) => ({ code, name: `险种 ${code}`, parentCode: '', unit: '元',
  selected: false, options, deductibleOptions: [], ...extras });
const preparation = { id: 'prep-1', sessionId: 'session-1', vehicleRevision: 2, status: 'PREPARED',
  catalog: { riskType: '0808', coverages: [
    row('BZ'), row('101', [], { deductibleOptions: [option('0 元免赔', '0 元免赔')] }),
    row('102', [option('200 万', '2000000')]), row('103', [option('1 万', '10000')]),
    row('104', [option('1 万', '10000')]), row('73', [option('20 万', '200000')]),
    row('78', [option('不投保', '0')]), row('79', [option('不投保', '0')]),
    row('74', [option('2 次', '2 次')], { offAction: '关', offSource: 'PROTOCOL' }),
  ] } };
const selectedCatalog = { '101': '0 元免赔', '102': '2000000', '103': '10000', '104': '10000',
  '73': '200000', '78': '0', '79': '0', '74': catalogOffChoice };

test('prepared ordinary car uses only real catalog choices and explicit protocol off', () => {
  const form = { platformCode: 'TAIKANG', plan: 'FULL', thirdPartyAmount: '3000000', medicalAmount: '500000' };
  const result = preparedCatalogInput(form, preparation, selectedCatalog);
  assert.ok(!result.error);
  assert.equal(result.input.preparationId, 'prep-1');
  assert.equal(result.input.thirdPartyAmount, '2000000');
  assert.equal(result.input.medicalAmount, '200000');
  assert.equal(result.input.medicalDriverAmount, '0');
  assert.equal(result.input.medicalPassengerAmount, '0');
  assert.deepEqual(result.input.additionalCovers, { '101': '0 元免赔', '74': '关' });
  assert.equal(catalogRowKind('202'), 'main');
  assert.equal(catalogRowKind('201'), 'loss');
  assert.equal(catalogRowKind('274'), 'additional');
});

test('prepared plan never defaults to first insurer option or reuses stale selections', () => {
  const form = { platformCode: 'TAIKANG', plan: 'FULL', thirdPartyAmount: '3000000' };
  assert.match(preparedCatalogInput(form, preparation, {}).error, /明确选择/);
  assert.match(preparedCatalogInput(form, preparation, { ...selectedCatalog, '74': 'not-offered' }).error, /不在当前目录/);
  assert.match(preparedCatalogInput(form, { ...preparation, catalog: { ...preparation.catalog, riskType: '0809' } }, selectedCatalog).error, /三者险档位/);
  const compulsory = preparedCatalogInput({ ...form, plan: 'COMPULSORY' }, preparation, {});
  assert.equal(compulsory.input.thirdPartyAmount, '0');
  assert.deepEqual(compulsory.input.additionalCovers, {});
  assert.equal(compulsory.input.preparationId, 'prep-1');
});

test('supplier 不投保 amountEname=2 is not a two-yuan main risk; explicit protocol zero is separate', () => {
  const special = { ...preparation, catalog: { ...preparation.catalog, coverages: preparation.catalog.coverages.map((item) =>
    item.code === '103' ? { ...item, options: [option('不投保', '2'), option('1 万', '10000')], offAction: '0', offSource: 'PROTOCOL' }
      : item) } };
  assert.deepEqual(catalogRowOptions(special.catalog.coverages.find((item) => item.code === '103')),
    [option('1 万', '10000')]);
  const form = { platformCode: 'TAIKANG', plan: 'FULL' };
  assert.match(preparedCatalogInput(form, special, { ...selectedCatalog, '103': '2' }).error, /不在当前目录/);
  const zero = preparedCatalogInput(form, special, { ...selectedCatalog, '103': catalogOffChoice });
  assert.ok(!zero.error);
  assert.equal(zero.input.driverAmount, '0');
  const compulsoryOnly = { ...special, catalog: { ...special.catalog, coverages: special.catalog.coverages.map((item) =>
    item.code === '102' ? { ...item, options: [option('不投保', '2')] } : item) } };
  assert.match(preparedCatalogInput(form, compulsoryOnly, selectedCatalog).error, /三者险档位/);
  assert.deepEqual(catalogRowOptions(row('74', [option('不投保', '2'), option('2 次', '2 次')])),
    [option('2 次', '2 次')]);
});

test('catalog read-only gift without offered option is never a default additional cover', () => {
  const gift = { ...preparation, catalog: { ...preparation.catalog,
    coverages: [...preparation.catalog.coverages, row('GIFT', [], { selected: true })] } };
  const result = preparedCatalogInput({ platformCode: 'TAIKANG', plan: 'FULL' }, gift, selectedCatalog);
  assert.ok(!result.error);
  assert.ok(!Object.hasOwn(result.input.additionalCovers, 'GIFT'));
});

test('new-energy prepared quote uses 201-204 family and never fixed 101-104 limits', () => {
  const electric = { ...preparation, id: 'prep-ev', catalog: { riskType: '0809', coverages: [
    row('BZ'), row('201', [], { deductibleOptions: [option('1 千元免赔', '1 千元免赔')] }),
    row('202', [option('500 万', '5000000')]), row('203', [option('2 万', '20000')]),
    row('204', [option('2 万', '20000')]),
    row('205', [option('投保', '投保')], { offAction: '关', offSource: 'PROTOCOL' }),
  ] } };
  const result = preparedCatalogInput({ platformCode: 'TAIKANG', plan: 'FULL', thirdPartyAmount: '2000000' },
    electric, { '201': '1 千元免赔', '202': '5000000', '203': '20000', '204': '20000', '205': catalogOffChoice });
  assert.ok(!result.error);
  assert.equal(result.input.thirdPartyAmount, '5000000');
  assert.equal(result.input.driverAmount, '20000');
  assert.equal(result.input.passengerAmount, '20000');
  assert.deepEqual(result.input.additionalCovers, { '201': '1 千元免赔', '205': '关' });
});

test('quote result distinguishes insurer returned amount, actual premium and explicit service count', () => {
  assert.deepEqual(coverageDetails({ code: '102', name: '三者险', amount: '2000000', premium: '118.20' }), {
    name: '三者险', code: '102', amount: '¥ 2,000,000.00', premium: '¥ 118.20', serviceCount: null,
  });
  assert.deepEqual(coverageDetails({ kindCode: '74', kindCName: '道路救援', amount: '按条款', premium: '0', serviceCount: 2 }), {
    name: '道路救援', code: '74', amount: '按条款', premium: '¥ 0.00', serviceCount: '2 次',
  });
  assert.equal(coverageDetails({ amount: '', premium: null, serviceCount: 0 }).serviceCount, '0 次');
  assert.equal(coverageDetails({ amount: '', premium: null }).amount, '未返回');
  assert.equal(coverageDetails({ amount: '', premium: null }).premium, '未返回');
});

test('quote desk visibly separates frozen request selection from insurer-returned facts', () => {
  const source = readFileSync(new URL('../src/views/QuoteDesk.vue', import.meta.url), 'utf8');
  assert.match(source, /本次请求方案（非保司实时报费）/);
  assert.match(source, /保司实际返回/);
  assert.match(source, /返回保额/);
  assert.match(source, /实际保费/);
  assert.match(source, /服务次数/);
  assert.match(source, /v-if="latestQuote\.requestedSelection"/);
  assert.match(source, /本会话报价历史（原记录不覆盖）/);
  assert.match(source, /按该编号查询原回执/);
});

test('explicit save-and-requote is unavailable for pending original receipts, motorcycles and submitted orders', () => {
  const base = { vehicleType: 'CAR', status: 'BOT', quotes: [{ status: 'QUOTED' }] };
  assert.equal(maySaveAndRequote(base), true);
  assert.equal(maySaveAndRequote({ ...base, quotes: [{ status: 'FAILED' }] }), true);
  assert.equal(maySaveAndRequote({ ...base, quotes: [{ status: 'OUTCOME_UNKNOWN' }, { status: 'QUOTED' }] }), false);
  assert.equal(maySaveAndRequote({ ...base, vehicleType: 'MOTORCYCLE' }), false);
  assert.equal(maySaveAndRequote({ ...base, orderId: 'old-order' }), false);
});

test('saving is not authority to re-quote after revision, account or session changes', () => {
  const context = { sid: 's1', owner: 'token-a', activeSid: 's1', activeOwner: 'token-a',
    saved: { id: 's1', vehicleRevision: 3 }, current: { id: 's1', vehicleRevision: 3 } };
  assert.equal(savedRequoteContextMatches(context), true);
  assert.equal(savedRequoteContextMatches({ ...context, activeOwner: 'token-b' }), false);
  assert.equal(savedRequoteContextMatches({ ...context, activeSid: 's2' }), false);
  assert.equal(savedRequoteContextMatches({ ...context, current: { id: 's1', vehicleRevision: 4 } }), false);
  assert.equal(savedRequoteContextMatches({ ...context, owner: '' }), false);
});

test('multiple supplier models require an explicit matching candidate, never first-item fallback', () => {
  const prep = { status: 'MODEL_SELECTION_REQUIRED', sessionId: 's1', vehicleRevision: 2,
    modelCandidates: [{ modelCode: 'A-1', modelName: '车型甲' }, { modelCode: 'B-2', modelName: '车型乙' }] };
  assert.equal(modelResolutionAllowed(prep, 's1', 2, ''), false);
  assert.equal(modelResolutionAllowed(prep, 's1', 2, 'B-2'), true);
  assert.equal(modelResolutionAllowed(prep, 's1', 2, 'C-3'), false);
  assert.equal(modelResolutionAllowed(prep, 's1', 3, 'A-1'), false);
  assert.equal(modelResolutionAllowed({ ...prep, status: 'OUTCOME_UNKNOWN' }, 's1', 2, 'A-1'), false);
});

test('same model selection reuses its fixed local key; another model or revision cannot replace it', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  const first = rememberModelResolution(storage, 's1', 'prep-1', 2, 'B-2', () => 'one-key');
  assert.equal(first.key, 'one-key');
  assert.deepEqual(rememberModelResolution(storage, 's1', 'prep-1', 2, 'B-2', () => assert.fail('new key')), first);
  assert.throws(() => rememberModelResolution(storage, 's1', 'prep-1', 2, 'A-1', () => 'bad'), /已有另一车型/);
  assert.throws(() => rememberModelResolution(storage, 's1', 'prep-1', 3, 'B-2', () => 'bad'), /已有另一车型/);
});

test('manual orders never display unconfirmed premiums as zero and agents cannot confirm them', () => {
  assert.equal(money(null), '—');
  assert.equal(orderAmount(null), '待人工核价');
  assert.equal(orderAmount('123.40'), '¥ 123.40');
  const order = { status: 'PROCESSING', quoteId: null, premiumConfirmed: false };
  assert.ok(!orderStateOptions(order, 'AGENT').includes('COMPLETED'));
  assert.ok(orderStateOptions(order, 'SERVICE').includes('PROCESSING'));
  assert.deepEqual(orderStateOptions({ ...order, status: 'COMPLETED' }, 'SERVICE'), []);
});
