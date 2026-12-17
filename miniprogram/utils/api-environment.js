const DEV_ORIGIN_KEY = 'tk.devApiOrigin'
const READ_ONLY_ORIGIN = 'http://127.0.0.1:18083'
const API_PATH = '/api/v1'

// 不依赖小程序运行时是否实现全局 URL。仅接受整个 origin，不接受路径、端口外的
// 数字编码、用户信息、查询、片段或反斜杠，避免校验和最终 HTTP 客户端解析不同。
function validPublicHost(host) {
  const labels = host.split('.')
  if (host.length > 253 || labels.length < 2 ||
      !labels.every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
      !/^[a-z]{2,63}$/.test(labels[labels.length - 1])) return false
  return !/(?:^|\.)(?:localhost|localdomain|local|lan|internal|intranet|home|corp|test|example|invalid|arpa|onion)$/.test(host) &&
    !/(?:^|\.)example\.(?:com|net|org)$/.test(host)
}

function validLocalHost(host) {
  if (host === 'localhost') return true
  const parts = host.split('.')
  if (parts.length !== 4 ||
      !parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return false
  const [a, b] = parts.map(Number)
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

function baseUrlFor(env, origin) {
  if (typeof origin !== 'string' || /\s/.test(origin)) return ''
  const match = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/i.exec(origin)
  if (!match) return ''
  const scheme = match[1].toLowerCase(), host = match[2].toLowerCase(), port = match[3]
  if (env === 'develop') {
    if (!validLocalHost(host) || (port && Number(port) > 65535)) return ''
  } else if (env === 'trial' || env === 'release') {
    // 团队发布约束使用隐式 HTTPS 443，和三项微信后台合法域名保持一致。
    if (scheme !== 'https' || port || !validPublicHost(host)) return ''
  } else return ''
  return scheme + '://' + host + (port ? ':' + port : '') + API_PATH
}

function inDevTools(platform) {
  try {
    return (platform.getDeviceInfo?.().platform || platform.getSystemInfoSync?.().platform) === 'devtools'
  } catch (_) { return false }
}

function runtimeTarget(platform, origins) {
  try {
    const env = platform.getAccountInfoSync().miniProgram.envVersion
    if (env === 'develop') {
      const override = platform.getStorageSync(DEV_ORIGIN_KEY)
      const hasOverride = override !== '' && override != null
      // 共享开发默认值与正式地址使用相同的 HTTPS 校验。存储覆盖只能是本地地址，异常不回退。
      const useMapping = !hasOverride && origins.sharedOnly?.develop === true
      const base = baseUrlFor(useMapping ? 'release' : env, hasOverride ? override : origins.develop)
      const readOnlyProxy = /^https?:\/\/(?:localhost|127\.0\.0\.1):18083\/api\/v1$/.test(base)
      // A copied developer-tools setting must never send credentials to a phone's own loopback.
      if (readOnlyProxy && !inDevTools(platform)) return { env, base: '', sharedOnly: true }
      return { env, base, sharedOnly: useMapping || readOnlyProxy, readOnlyProxy }
    }
    if (env === 'trial' || env === 'release')
      return { env, base: baseUrlFor(env, origins[env]), sharedOnly: origins.sharedOnly?.[env] === true }
  } catch (_) {
    // 接口不可用、环境信息异常或本地读取失败：不猜测环境，不发网络请求。
  }
  return { env: '', base: '' }
}

const runtimeBaseUrl = (platform, origins) => runtimeTarget(platform, origins).base
module.exports = { baseUrlFor, runtimeBaseUrl, runtimeTarget, inDevTools, DEV_ORIGIN_KEY, READ_ONLY_ORIGIN }
