// Synthetic WeChat callbacks only. No pictures, network or user permissions are accessed.
const test = require('node:test')
const assert = require('node:assert/strict')
const media = require('../utils/media')
const api = require('../utils/api')
function page() {
  let def
  global.Page = v => { def = v }
  delete require.cache[require.resolve('../pages/assistant/index')]
  require('../pages/assistant/index')
  const p = { ...def, data: structuredClone(def.data), setData(o) { Object.assign(this.data, o) } }
  p.data.session = { id: 'synthetic' }
  return p
}
function rejectPicker(err, permissions = {}) {
  global.wx = {
    requirePrivacyAuthorize: o => o.success({}),
    chooseMedia: o => o.fail(err), chooseMessageFile: o => o.fail(err),
    getAppAuthorizeSetting: () => permissions, openAppAuthorizeSetting() {},
  }
}
test('隐私声明失败优先于系统权限；展示的诊断不携带文件路径等原始信息', async t => {
  for (const source of ['ALBUM','CHAT']) {
    rejectPicker({ errno:112, errMsg:'not declared: /private/secret.jpg?token=x' }, {albumAuthorized:'denied'})
    const p=page()
    const upload=t.mock.method(api,'upload', () => { throw new Error('unexpected') })
    await p.uploadDocument(source)
    assert.match(p.data.pickerHelp.text,/隐私声明/)
    assert.equal(p.data.pickerHelp.settings,false)
    assert.equal(p.data.pickerHelp.ref,(source==='CHAT'?'chooseMessageFile':'chooseMedia')+' · 112')
    assert.equal(p.data.uploadNote,'')
    assert.equal(p.data.error,'')
    assert.equal(upload.mock.callCount(),0)
    upload.mock.restore()
  }
})
test('系统拒绝才显示对应设置按钮；由用户点击触发，不会自行上传', async () => {
  for(const [source,label] of [['ALBUM','照片'],['CAMERA','相机']]) {
    rejectPicker({ errno:3 })
    let settingsOpens=0
    wx.openAppAuthorizeSetting=()=>settingsOpens++
    const p=page()
    await p.uploadDocument(source)
    assert.ok(p.data.pickerHelp.settings)
    assert.ok(p.data.pickerHelp.text.includes(label))
    assert.equal(settingsOpens,0)
    p.openPhotoSettings()
    assert.equal(settingsOpens,1)
  }
})
test('能区分明确授权拒绝、系统权限状态、聊天来源及未知错误', async () => {
  for(const [source,err,permission,kind] of [
    ['ALBUM',{errno:103},{albumAuthorized:'denied'},'SYSTEM'],
    ['ALBUM',{errno:103},{albumAuthorized:'not determined'},'AUTHORIZE'],
    ['ALBUM',{errno:3},{},'SYSTEM'],
    ['CAMERA',{errMsg:'chooseMedia:fail auth deny'},{cameraAuthorized:'denied'},'SYSTEM'],
    ['CHAT',{errno:3},{albumAuthorized:'denied'},'PICKER'],
    ['CHAT',{errMsg:'chooseMessageFile:fail auth deny'},{albumAuthorized:'denied'},'AUTHORIZE'],
    ['ALBUM',{errMsg:'chooseMedia:fail private debug text'},{},'PICKER'],
    ['ALBUM',{errno:104,errMsg:'chooseMedia:fail jsapi user authorize canceled'},{},'AUTHORIZE'],
    ['ALBUM',{errMsg:'chooseMedia:fail api scope is not declared in the privacy agreement'},{},'DECLARATION'],
  ]) {
    rejectPicker(err,permission)
    await assert.rejects(media.chooseImages(source),e=>e.pickerKind===kind && !e.message.includes('private debug'))
  }
})
test('取消/隐私拒绝/文件校验不触发上传，不提示刷新原上传', async t => {
  const upload=t.mock.method(api,'upload',()=>{throw new Error('unexpected')})
  const p=page()
  rejectPicker({errMsg:'chooseMedia:fail cancel'})
  p.data.uploadNote='old'
  await p.uploadDocument('ALBUM')
  assert.equal(p.data.pickerHelp,null)
  assert.equal(p.data.uploadNote,'')
  let pickerCalls=0
  wx.requirePrivacyAuthorize=o=>o.fail({errno:104})
  wx.chooseMedia=()=>pickerCalls++
  await p.uploadDocument('ALBUM')
  assert.match(p.data.pickerHelp.text,/隐私授权/)
  assert.equal(pickerCalls,0)
  wx.requirePrivacyAuthorize=o=>o.success({})
  wx.chooseMedia=o=>o.success({tempFiles:[{tempFilePath:'synthetic',size:11*1024*1024}]})
  await p.uploadDocument('ALBUM')
  assert.match(p.data.pickerHelp.text,/10MB/)
  assert.equal(p.data.uploadNote,'')
  assert.equal(upload.mock.callCount(),0)
})
test('已发起上传但没有回执，仍提醒查会话，不误报选图权限', async t => {
  const p=page()
  t.mock.method(media,'chooseImages',async()=>[{path:'synthetic'}])
  t.mock.method(api,'upload',async()=>{throw new Error('连接中断')})
  await p.uploadDocument('ALBUM')
  assert.match(p.data.uploadNote,/上传未获确认/)
  assert.equal(p.data.pickerHelp,null)
})
test('手机聊天选图 112 后仅展示相册入口；主动点击才再次授权，取消时不上传或发消息', async t => {
  rejectPicker({errno:112})
  wx.getDeviceInfo = () => ({platform:'ios'})
  let auth = 0, album = 0, chat = 0, finish
  wx.requirePrivacyAuthorize = o => { auth++; o.success() }
  wx.chooseMessageFile = o => { chat++; o.fail({errno:112}) }
  wx.chooseMedia = o => { album++; assert.deepEqual(o.sourceType,['album']); finish=o }
  const upload=t.mock.method(api,'upload',()=>assert.fail('不应上传'))
  const post=t.mock.method(api,'post',()=>assert.fail('不应发送/OCR/报价'))
  const p=page()
  await p.uploadDocument('CHAT')
  assert.match(p.data.pickerHelp.text,/微信聊天.*选中的文件/)
  assert.equal(p.data.pickerHelp.offerAlbum,true)
  assert.deepEqual([chat,auth,album],[1,1,0])
  const picking=p.chooseAlbumInstead()
  await p.chooseAlbumInstead()
  assert.deepEqual([chat,auth,album],[1,2,1])
  finish.fail({errno:1,errMsg:'chooseMedia:fail cancel'})
  await picking
  assert.equal(p.data.pickerHelp,null)
  assert.equal(p.data.selectingUploadSource,false)
  assert.deepEqual([upload.mock.callCount(),post.mock.callCount()],[0,0])
})
test('相册本身也未声明时不循环、不上传，仍可打开手填', async t => {
  rejectPicker({errno:112})
  wx.getDeviceInfo = () => ({platform:'android'})
  const album=t.mock.method(wx,'chooseMedia')
  const chat=t.mock.method(wx,'chooseMessageFile')
  const upload=t.mock.method(api,'upload',()=>assert.fail('不应上传'))
  const post=t.mock.method(api,'post',()=>assert.fail('不应发送'))
  const p=page()
  await p.uploadDocument('CHAT')
  await p.chooseAlbumInstead()
  assert.match(p.data.pickerHelp.text,/相册.*选中的照片或视频信息.*手动填写/)
  assert.equal(p.data.pickerHelp.offerAlbum,false)
  await p.chooseAlbumInstead()
  p.openForm()
  assert.equal(p.data.showForm,true)
  assert.deepEqual([chat,album,upload,post].map(m=>m.mock.callCount()),[1,1,0,0])
})
test('不会在桌面、别的会话或通用隐私请求失败时使用相册恢复入口', async t => {
  rejectPicker({errno:112})
  const album=t.mock.method(wx,'chooseMedia')
  const p=page()
  wx.getDeviceInfo=()=>({platform:'devtools'})
  await p.uploadDocument('CHAT')
  assert.equal(p.data.pickerHelp.offerAlbum,false)
  wx.getDeviceInfo=()=>({platform:'ios'})
  await p.uploadDocument('CHAT')
  assert.equal(p.data.pickerHelp.offerAlbum,true)
  p.data.session={id:'another'}
  await p.chooseAlbumInstead()
  wx.requirePrivacyAuthorize=o=>o.fail({errno:112})
  await p.uploadDocument('CHAT')
  assert.equal(p.data.pickerHelp.offerAlbum,false)
  assert.equal(album.mock.callCount(),0)
})
