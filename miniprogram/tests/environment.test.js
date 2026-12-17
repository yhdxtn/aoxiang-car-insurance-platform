const test = require('node:test')
const assert = require('node:assert/strict')
const { baseUrlFor, runtimeBaseUrl, runtimeTarget } = require('../utils/api-environment')
const { check } = require('../../scripts/check-mini-env')

// Fixtures only; all wx network calls are intercepted, including the valid-host cases.
const origins = { develop: 'http://192.168.1.42:18080', trial: 'https://trial.fixture.cn', release: 'https://api.fixture.cn',
  sharedOnly: { trial: true, release: true } }
const wxStub = (env, getStorageSync = () => '') => ({
  getAccountInfoSync: () => ({ miniProgram: { envVersion: env } }),
  getStorageSync,
})

test('三环境默认直达原保险平台公网映射；开发覆盖不能改到另一公网域名或静默回落', () => {
  const mapped = require('../api-origins')
  for (const env of ['develop', 'trial', 'release']) {
    const target = runtimeTarget(wxStub(env), mapped)
    assert.equal(target.base, 'https://management.astrogate.online/api/v1')
    assert.equal(target.sharedOnly, true)
  }
  for (const origin of ['https://api.fixture.cn', 'https://management.astrogate.online', 'http://127.0.0.1:18083/path']) {
    assert.equal(runtimeBaseUrl(wxStub('develop', () => origin), mapped), '')
  }
  const local = runtimeTarget(wxStub('develop', () => 'http://127.0.0.1:18080'), mapped)
  assert.equal(local.base, 'http://127.0.0.1:18080/api/v1')
  assert.equal(local.sharedOnly, false)
})

test('开发覆盖仅限局域网 / 回环 origin，格式异常不回退', () => {
  assert.equal(runtimeBaseUrl(wxStub('develop'), origins), origins.develop + '/api/v1')
  for (const origin of ['http://10.1.2.3:18080', 'https://172.31.255.254', 'http://127.0.0.1:1']) {
    assert.equal(runtimeBaseUrl(wxStub('develop', (key) => {
      assert.equal(key, 'tk.devApiOrigin')
      return origin
    }), origins), origin + '/api/v1')
  }
  for (const origin of ['http://172.32.0.1', 'http://192.168.001.3', 'https://api.fixture.cn',
    'http://10.0.0.1:65536', 'http://10.1.2.256', 'http://localhost:0', true]) {
    assert.equal(runtimeBaseUrl(wxStub('develop', () => origin), origins), '')
  }
})

test('体验/正式不读本地覆盖、彼此不回退，也不使用开发默认值', () => {
  const neverRead = () => assert.fail('非开发环境不应访问覆盖值')
  for (const env of ['trial', 'release']) {
    assert.equal(runtimeBaseUrl(wxStub(env, neverRead), origins), origins[env] + '/api/v1')
    assert.equal(runtimeBaseUrl(wxStub(env), { ...origins, [env]: '' }), '')
  }
  for (const platform of [undefined, {}, wxStub(''), wxStub('unknown'), wxStub('__proto__'),
    { getAccountInfoSync() { throw Error('unavailable') } }]) {
    assert.equal(runtimeBaseUrl(platform, origins), '')
  }
})

test('发布地址拒绝 IP、默认样例、内网、凭据、路径和歧义拼写', () => {
  const bad = [
    undefined, 'http://api.fixture.cn', 'https://127.0.0.1', 'https://[::1]', 'https://192.168.1.42',
    'https://2130706433', 'https://0x7f.0x1', 'https://localhost', 'https://a.local', 'https://api.internal',
    'https://a.example.com', 'https://a.test', 'https://api.fixture.cn:443', 'https://u:p@api.fixture.cn',
    'https://api.fixture.cn/api/v1', 'https://api.fixture.cn/', 'https://api.fixture.cn?k=v',
    'https://api.fixture.cn#f', 'https://api.fixture.cn\\x', 'https://api%2efixture.cn',
    'https://api..fixture.cn', 'https://-api.fixture.cn', ' https://api.fixture.cn',
    'https://api.fixture.cn\n',
  ]
  for (const env of ['trial', 'release']) for (const candidate of bad) {
    assert.equal(baseUrlFor(env, candidate), '', String(candidate))
  }
})

test('离线预检独立检查目标环境及本机开发者工具覆盖', () => {
  const shared = { setting: { urlCheck: true } }, disabled = { setting: { urlCheck: false } }
  assert.deepEqual(check('trial', origins, shared, {}), [])
  assert.deepEqual(check('release', origins, shared, shared), [])
  assert.equal(check('develop', origins, shared, {}).length, 1)
  assert.equal(check('release', { ...origins, release: '' }, disabled, disabled).length, 3)
  assert.equal(check('trial', origins, shared, disabled).length, 1)
  assert.equal(check('release', { ...origins, sharedOnly: {} }, shared, {}).length, 1)
})

test('request / uploadFile / downloadFile 均使用所选 origin，空地址时三者均不联网', async () => {
  const api = require('../utils/api')
  const table = require('../api-origins')
  const oldTrial = table.trial, oldWx = global.wx, oldShared = table.sharedOnly.trial
  const sent = []
  function capture(response) {
    return (options) => {
      sent.push(options.url)
      options.success(response)
      return {}
    }
  }
  const actions = [
    () => api.get('/public/config', false),
    () => api.upload('s', { path: 'wxfile://fixture' }, 'OTHER', 'CHAT'),
    () => api.download('f'),
  ]
  try {
    table.trial = origins.trial
    table.sharedOnly.trial = false // Standalone transport fixture.
    global.wx = {
      ...wxStub('trial', (key) => key === 'tk.token' ? {
        value: 'unit-test-token', backendMode: 'standalone', env: 'trial', base: origins.trial + '/api/v1',
      } : ''),
      request: capture({ statusCode: 200, data: { mode: 'live', allowDemoLogin: false } }),
      uploadFile: capture({ statusCode: 200, data: '{}' }),
      downloadFile: capture({ statusCode: 200, tempFilePath: 'wxfile://fixture' }),
    }
    for (const action of actions) await action()
    assert.deepEqual(sent, ['/public/config', '/public/config', '/sessions/s/files', '/public/config', '/files/f'].map(p => origins.trial + '/api/v1' + p))
    table.trial = ''
    for (const action of actions) await assert.rejects(action())
    assert.equal(sent.length, 5)
  } finally {
    table.trial = oldTrial
    table.sharedOnly.trial = oldShared
    if (oldWx === undefined) delete global.wx
    else global.wx = oldWx
  }
})
