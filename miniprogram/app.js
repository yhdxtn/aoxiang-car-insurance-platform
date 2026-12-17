const api = require('./utils/api')
const config = require('./config')
const CONFIG_TTL_MS = 5 * 60 * 1000
App({
  globalData: {
    user: null,
    config: null,
    configAt: 0,
    configPromise: null,
    inviteCode: '',
    orderCache: null,
    profileCache: null,
  },
  onLaunch(options) {
    this.globalData.user = api.token() ? wx.getStorageSync('tk.user') || null : null
    this.globalData.inviteCode =
      (options.query && options.query.inviteCode) || ''
    if (wx.onNeedPrivacyAuthorization)
      wx.onNeedPrivacyAuthorization((resolve) => {
        const pages = getCurrentPages()
        const page = pages[pages.length - 1]
        if (['pages/assistant/index', 'pages/shared-quote/index'].includes(page?.route) &&
            typeof page.requestPrivacyDecision === 'function')
          page.requestPrivacyDecision(resolve)
        else resolve({ event: 'disagree' })
      })
    // 提前建立配置与首屏数据缓存，首次切换订单/我的时直接显示结果。
    this.loadConfig().catch(() => {})
    this.preloadAccountData()
  },
  onHide() {
    api.retireReleaseProbes()
    this._hiddenAt = Date.now()
  },
  onShow() {
    const hiddenAt = this._hiddenAt
    this._hiddenAt = null
    if (hiddenAt != null && Date.now() - hiddenAt >= CONFIG_TTL_MS) {
      // WeChat may resume a long-suspended request after the new foreground read.
      // Retire it; never let its delayed response overwrite the fresh config.
      this.globalData.configPromise = null
      return this.loadConfig(true).catch(() => {})
    }
  },
  loadConfig(force = false) {
    const state = this.globalData
    const target = api.targetKey()
    if (state.configTarget !== target) {
      state.configTarget = target
      state.configPromise = state.config = state.orderCache = state.profileCache = null
      state.user = api.token() ? wx.getStorageSync('tk.user') || null : null
    }
    if (state.configPromise) return state.configPromise
    const age = Date.now() - state.configAt
    if (!force && state.config && age >= 0 && age < CONFIG_TTL_MS)
      return Promise.resolve(state.config)
    state.config = null
    state.configAt = 0
    const task = api.get('/public/config', false).then((value) => {
      if (state.configPromise !== task)
        throw Object.assign(new Error('连接状态已变化，请重试'), { code: 'READ_SUPERSEDED' })
      // A proxy/login HTML page can be HTTP 200. Do not cache it as configuration.
      if (!value || !['live', 'demo'].includes(value.mode) ||
          ((config.apiTarget.sharedOnly || value.backendMode || value.miniContract) &&
            !api.sharedConfig(value))) throw api.invalidResponse()
      if (api.token() && api.isShared() !== api.sharedConfig(value)) this.clearAuth()
      state.config = value
      state.configAt = Date.now()
      return value
    }).finally(() => {
      if (state.configPromise === task) state.configPromise = null
    })
    state.configPromise = task
    return task
  },
  preloadAccountData() {
    const owner = api.token()
    if (!owner || api.isShared()) return
    Promise.all([
      api.get('/orders?page=1&size=15'),
      api.get('/auth/me'),
      api.get('/points'),
    ])
      .then(([orders, user, points]) => {
        if (api.token() !== owner) return
        const now = Date.now()
        this.globalData.orderCache = { at: now, result: orders }
        this.globalData.profileCache = { at: now, user, points }
        this.globalData.user = user
      })
      .catch(() => {})
  },
  setAuth(auth) {
    const shared = api.sharedConfig(this.globalData.config)
    if (shared ? (auth?.backendMode !== 'shared220' || auth.mode !== 'live' || !api.sharedPrincipal(auth.user))
      : !!auth?.backendMode) throw api.invalidResponse()
    api.setToken(auth.token, auth.backendMode || 'standalone', shared && auth.user.workbenchCustomer === true)
    wx.setStorageSync('tk.user', auth.user)
    wx.setStorageSync('tk.mode', auth.mode || 'live')
    this.globalData.user = auth.user
    this.globalData.orderCache = null
    this.globalData.profileCache = null
    this.preloadAccountData()
  },
  clearAuth() {
    api.clearToken()
    wx.removeStorageSync('tk.user')
    wx.removeStorageSync('tk.mode')
    this.globalData.user = null
    this.globalData.orderCache = null
    this.globalData.profileCache = null
  },
})
