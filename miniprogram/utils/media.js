const config = require('../config')
const api = require('./api')
const ALLOWED_EXT = /\.(jpe?g|png|webp)$/i
const fileIssue = (text) => Object.assign(new Error(text), { pickerKind: 'FILE' })
function validateFile(file) {
  if (!file || !file.path) throw fileIssue('没有读取到图片，请重新选择')
  if (file.size > config.maxImageBytes)
    throw fileIssue('单张图片不能超过 10MB，请压缩后上传')
  if (
    file.type &&
    !['image', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)
  )
    throw fileIssue('只支持 JPG、PNG 和 WEBP 图片')
  // 相册临时路径可能没有后缀；聊天文件的真实文件名存在时明确校验扩展名。
  if (file.name && /\.[^.]+$/.test(file.name) && !ALLOWED_EXT.test(file.name))
    throw fileIssue('请使用 JPG、PNG 或 WEBP 图片')
  return file
}
// Never forward raw errMsg: SDK messages may contain a file path or account data.
function pickerError(source, stage, details = {}) {
  const errno = details && details.errno != null && /^-?\d{1,8}$/.test(String(details.errno)) ? Number(details.errno) : null
  const msg = String(details?.errMsg || details?.message || '').toLowerCase()
  const chat = source === 'CHAT' || source === 'WEB'
  const camera = source === 'CAMERA'
  const name = chat ? (source === 'WEB' ? '本地文件' : '聊天文件') : camera ? '相机' : '相册'
  const apiName = stage === 'privacy' ? 'requirePrivacyAuthorize' : chat ? 'chooseMessageFile' : 'chooseMedia'
  function fail(kind, message, settings = false) {
    return Object.assign(new Error(message), { pickerKind: kind, settings, ref: apiName + (errno === null ? '' : ' · ' + errno) })
  }
  if (stage === 'picker' && (errno === 112 || /not declared in the privacy/.test(msg))) {
    const missing = chat ? '选中的文件' : '选中的照片或视频信息'
    const action = source === 'CHAT' ? '从微信聊天选图' : source === 'WEB' ? '从电脑选图' : camera ? '拍照' : '从相册选图'
    const error = fail('DECLARATION', action + '暂不可用：小程序的「' + missing + '」隐私声明尚未生效。无需修改手机权限，可先手动填写。')
    error.offerAlbum = source === 'CHAT' && !desktopPicker() && typeof wx.chooseMedia === 'function'
    return error
  }
  if ([112,101100,1025,101101].includes(errno) || /not declared in the privacy|appid privacy api banned/.test(msg))
    return fail('DECLARATION', '微信暂未允许小程序使用此选图功能。无需修改手机权限，可先手动填写。')
  if (errno === 101102 || /privacy permission is not authorized/.test(msg))
    return fail('PRIVACY', '还没有同意小程序隐私保护指引，请重新选择资料并查看指引。')
  if (stage === 'picker' && (errno === 1 || (errno === null && /(?:^|:\s*fail\s+|^fail\s+)(?:cancel|canceled|cancelled|取消)[.!。\s]*$/i.test(msg))))
    return Object.assign(fail('CANCEL', ''), { cancelled: true })
  if (stage === 'privacy') return fail('PRIVACY', '本次未完成隐私授权。要选择资料，请重试并在微信提示中确认。')
  if (!chat) {
    let denied = errno === 3 || /system permission denied|auth denied by system/.test(msg)
    if (!denied && (errno === 103 || /auth.*den(?:y|ied)|permission denied/.test(msg))) {
      try {
        const state = wx.getAppAuthorizeSetting?.()
        denied = state?.[camera ? 'cameraAuthorized' : 'albumAuthorized'] === 'denied'
      } catch (_) {}
    }
    if (denied) return fail('SYSTEM', camera ? '微信无法使用相机。请在手机设置中允许微信使用相机，再点拍摄。' :
      '微信无法使用照片。请在手机设置中允许微信访问要上传的照片，再重新选择。', typeof wx.openAppAuthorizeSetting === 'function')
  }
  if (errno === 103 || errno === 104 || /auth.*den(?:y|ied)/.test(msg))
    return fail('AUTHORIZE', name + '授权未完成，请重新选择；也可以改用其他图片来源。')
  return fail('PICKER', name + '未打开，请重试或改用其他图片来源。')
}
function authorize(source) {
  return new Promise((resolve, reject) => {
    if (!wx.requirePrivacyAuthorize) {
      resolve()
      return
    }
    wx.requirePrivacyAuthorize({
      success: resolve,
      fail: (details) => reject(pickerError(source, 'privacy', details)),
    })
  })
}
async function chooseImages(source) {
  await authorize(source)
  return new Promise((resolve, reject) => {
    const fail = (details) => {
      const error = pickerError(source, 'picker', details)
      if (error.cancelled) resolve([])
      else reject(error)
    }
    if (source === 'CHAT' || source === 'WEB') {
      if (!wx.chooseMessageFile) {
        reject(
          fileIssue(
            source === 'WEB'
              ? '当前开发环境不支持电脑选图，请使用微信开发者工具或手机上传'
              : '当前微信版本暂不支持聊天选图，请更新微信或使用相册',
          ),
        )
        return
      }
      wx.chooseMessageFile({
        count: 4,
        type: 'image',
        success(result) {
          try {
            resolve(
              (result.tempFiles || []).map((file) =>
                validateFile({
                  path: file.path,
                  name: file.name,
                  size: file.size,
                  type: file.type,
                }),
              ),
            )
          } catch (error) {
            reject(error)
          }
        },
        fail,
      })
    } else {
      if (typeof wx.chooseMedia !== 'function') {
        reject(fileIssue('当前微信不支持此选图方式，请更新微信或从聊天记录选择图片。'))
        return
      }
      wx.chooseMedia({
        count: 4,
        mediaType: ['image'],
        sourceType: [source === 'CAMERA' ? 'camera' : 'album'],
        sizeType: ['compressed'],
        success(result) {
          try {
            resolve(
              (result.tempFiles || []).map((file) =>
                validateFile({
                  path: file.tempFilePath,
                  size: file.size,
                  type: file.fileType,
                }),
              ),
            )
          } catch (error) {
            reject(error)
          }
        },
        fail,
      })
    }
  })
}
function desktopPicker() {
  let platform = ''
  try {
    platform = wx.getDeviceInfo?.().platform || wx.getSystemInfoSync?.().platform || ''
  } catch (_) {}
  return ['devtools', 'windows', 'mac', 'macos'].includes(platform)
}
function selectSource() {
  const desktop = desktopPicker()
  const itemList = desktop
    ? ['从本地选择 / 拖入图片', '从微信聊天记录选择图片']
    : ['从本地相册选择', '从微信群 / 聊天记录选择', '拍摄照片']
  return new Promise((resolve) =>
    wx.showActionSheet({
      itemList,
      success: (result) =>
        resolve(
          desktop
            ? ['WEB', 'CHAT'][result.tapIndex]
            : ['ALBUM', 'CHAT', 'CAMERA'][result.tapIndex],
        ),
      fail: () => resolve(null),
    }),
  )
}
async function previewFile(fileId, cachedPath) {
  const path = cachedPath || (await api.download(fileId))
  wx.previewImage({ urls: [path], current: path })
  return path
}
module.exports = {
  validateFile,
  authorize,
  chooseImages,
  selectSource,
  previewFile,
}
