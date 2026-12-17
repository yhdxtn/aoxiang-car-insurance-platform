const test = require('node:test')
const assert = require('node:assert/strict')
const catalog = require('../utils/carrier-catalog')

const ready = (platformCode, vehicleType = 'CAR') => ({
  platformCode,
  displayName: platformCode,
  enabled: true,
  lifecycleStatus: 'ACTIVE',
  adapterStatus: 'READY',
  quoteReady: true,
  capabilities: [{ vehicleType, status: 'READY' }],
})

test('220 channels stay unavailable to the mini-program until quote-only contracts exist', () => {
  const result = catalog.project([
    ready('TAIKANG'),
    ready('XINBAO_API'),
  ], 'CAR')
  assert.deepEqual(result.ready.map((item) => item.platformCode), ['TAIKANG'])
  assert.equal(result.unavailable[0].platformCode, 'XINBAO_API')
  assert.match(result.unavailable[0].reason, /纯报价/)
  assert.match(catalog.hint(result.unavailable, 'CAR'), /鑫宝/)
})

test('阳光和大地摩托 remain hidden even if a stale catalog says READY', () => {
  const result = catalog.project([
    ready('MC_SUNSHINE', 'MOTORCYCLE'),
    ready('MC_DADI', 'MOTORCYCLE'),
  ], 'MOTORCYCLE')
  assert.deepEqual(result.ready, [])
  assert.deepEqual(result.unavailable.map((item) => item.platformCode), ['MC_SUNSHINE', 'MC_DADI'])
  assert.match(catalog.hint(result.unavailable, 'MOTORCYCLE'), /人工办理/)
})

test('incomplete or disabled catalog rows never become a selectable channel', () => {
  const row = ready('TAIKANG')
  row.capabilities[0].status = 'PLANNED'
  const result = catalog.project([row], 'CAR')
  assert.deepEqual(result.ready, [])
  assert.equal(result.unavailable[0].platformCode, 'TAIKANG')
})

test('generic readiness failures do not get mislabeled as an offline carrier', () => {
  const row = ready('TAIKANG')
  row.quoteReady = false
  const result = catalog.project([row], 'CAR')
  assert.equal(catalog.hint(result.unavailable, 'CAR'), '部分报价渠道当前未就绪，请由客服人工核对。')
})
