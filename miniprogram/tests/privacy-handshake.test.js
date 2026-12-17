// Isolated platform callbacks only: no network, login, real photo or saved permission.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const media = require('../utils/media')

function fixture() {
  let app, assistant, need, stack = []
  global.wx = { getStorageSync: () => '', onNeedPrivacyAuthorization: fn => { need = fn } }
  global.getCurrentPages = () => stack
  global.App = def => { app = def }
  global.Page = def => { assistant = def }
  for (const file of ['../app', '../pages/assistant/index']) {
    delete require.cache[require.resolve(file)]
    require(file)
  }
  app.loadConfig = () => Promise.resolve()
  app.onLaunch({ query: {} })
  function page() {
    const p = { ...assistant, route: 'pages/assistant/index', data: structuredClone(assistant.data),
      setData(patch) { Object.assign(this.data, patch) } }
    stack = [p]
    return p
  }
  return { page, need, top: (...pages) => { stack = pages } }
}
const agree = { currentTarget: { id: 'agree-privacy' } }

test('真实 WXML 同意只从匹配 ID 的原生授权事件进入，普通点击不绑定同意', () => {
  const wxml = fs.readFileSync(require.resolve('../pages/assistant/index.wxml'), 'utf8')
  const button = wxml.match(/<button\b[^>]*open-type="agreePrivacyAuthorization"[^>]*>/)[0]
  assert.match(button, /\bid="agree-privacy"/)
  assert.match(button, /\bbindagreeprivacyauthorization="acceptPrivacy"/)
  assert.doesNotMatch(button, /(?:bind|catch):?tap=/)
  assert.match(wxml, /bindtap="rejectPrivacy"/)
})

test('同页并发请求不丢失：点原生同意才携带 buttonId，一次结清', () => {
  const f = fixture(), p = f.page(), replies = []
  f.need(a => replies.push(['first', a, p.data.showPrivacy]))
  f.need(a => replies.push(['next', a, p.data.showPrivacy]))
  p.acceptPrivacy({ currentTarget: { id: 'unrelated' } })
  assert.deepEqual(replies, [])
  p.acceptPrivacy(agree)
  p.acceptPrivacy(agree)
  p.rejectPrivacy()
  assert.deepEqual(replies, ['first', 'next'].map(n => [n, { event: 'agree', buttonId: 'agree-privacy' }, true]))
  assert.equal(p.data.showPrivacy, false)
})

test('拒绝不打开相册且下一次可重新选择；不将拒绝当作同意', async () => {
  const f = fixture(), p = f.page()
  let pick = 0
  wx.requirePrivacyAuthorize = options => f.need(a => a.event === 'agree' ? options.success() : options.fail())
  wx.chooseMedia = o => { pick++; o.success({ tempFiles: [] }) }
  const first = media.chooseImages('ALBUM')
  p.rejectPrivacy()
  await assert.rejects(first)
  assert.equal(pick, 0)
  const retry = media.chooseImages('ALBUM')
  assert.equal(p.data.showPrivacy, true)
  p.acceptPrivacy(agree)
  assert.deepEqual(await retry, [])
  assert.equal(pick, 1)
})

test('跳走、卸载与非助手页均拒绝；旧页面不能给新页面的请求授权', () => {
  const f = fixture(), old = f.page(), results = []
  f.need(a => results.push(a.event))
  old.onHide()
  const next = f.page()
  f.need(a => results.push(a.event))
  old.onUnload()
  old.acceptPrivacy(agree)
  assert.deepEqual(results, ['disagree'])
  next.onUnload()
  f.need(a => results.push(a.event)) // disposed top, not a valid host
  f.top({ route: 'pages/orders/index' })
  f.need(a => results.push(a.event))
  assert.deepEqual(results, ['disagree', 'disagree', 'disagree', 'disagree'])
})

test('阅读平台指引回来仍可拒绝；阅读本身不算授权', () => {
  const f = fixture(), p = f.page(), results = []
  wx.openPrivacyContract = () => p.onHide()
  f.need(a => results.push(a))
  p.openPrivacyContract()
  assert.deepEqual(results, [])
  p.onShow()
  assert.equal(p.data.showPrivacy, true)
  p.rejectPrivacy()
  assert.deepEqual(results, [{ event: 'disagree' }])
})
