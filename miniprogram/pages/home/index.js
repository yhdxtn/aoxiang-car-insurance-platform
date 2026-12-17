const api = require('../../utils/api')
const auth = require('../../utils/auth')
const fmt = require('../../utils/format')
const config = require('../../config')
const { visibleConfig } = require('../../utils/shared-quote')
const motorcycle = require('../../utils/shared-motorcycle')
const RETRY_DELAYS = [1000, 4000]
const NETWORK_SWITCH_COOLDOWN = 2000
function transient(error) {
  return !!error && (
    (error.code === 'NETWORK_UNKNOWN' && !['TLS', 'DOMAIN'].includes(error.kind)) ||
    [408, 500, 502, 503, 504].includes(error.status)
  )
}
function recentSessions(result) {
  if (!result || !Array.isArray(result.items)) throw api.invalidResponse()
  return result.items.map((item) => {
    if (!item || !item.id) throw api.invalidResponse()
    return {
      id: item.id,
      title: (item.vehicle && item.vehicle.plateNo) || (fmt.typeLabels[item.vehicleType] || '车辆') + '报价',
      statusLabel: fmt.statusLabels[item.status] || '办理中',
      formattedTime: fmt.formatTime(item.createdAt),
    }
  })
}
Page({
  data: {
    developerConnection: '',
    shared: false, quoteReady: false, motorcycleReady: false,
    mode: '', configState: 'loading', configError: '', sessionState: 'idle',
    sessionError: '', sessions: [], loggedIn: false, authNotice: '', offline: false,
  },
  onShow() {
    this._visible = true
    this.setData({ developerConnection: api.developerConnection(), shared: !!config.apiTarget.sharedOnly })
    if (!this._unsubscribe) this._unsubscribe = api.onAuthChange(() => {
      this.setData({ motorcycleReady: false })
      this.loadSessions()
    })
    if (!this._networkListener && wx.onNetworkStatusChange && wx.offNetworkStatusChange) {
      this._networkListener = ({ isConnected, networkType }) => {
        if (!this._visible || typeof isConnected !== 'boolean') return
        const previous = this._connected
        const oldType = this._networkType
        this._connected = isConnected
        this._networkType = networkType
        this.setData({ offline: !isConnected })
        if (!isConnected) this.stopRecovery()
        else if (previous !== true || (networkType && networkType !== oldType)) this.networkChanged()
      }
      wx.onNetworkStatusChange(this._networkListener)
    }
    return this.load()
  },
  onHide() {
    this.detach()
    // The tab is cached by WeChat. Do not leave a previous account's plates in the view.
    this.setData({ offline: false, sessions: [], sessionState: 'idle', authNotice: '', loggedIn: false, motorcycleReady: false })
  },
  onUnload() {
    this.detach()
  },
  detach() {
    this._visible = false
    this._connectionDialog = null
    this.stopRecovery()
    if (this._unsubscribe) this._unsubscribe()
    if (this._networkListener) wx.offNetworkStatusChange(this._networkListener)
    this._networkListener = this._unsubscribe = this._configTask = this._sessionsTask = null
    this._connected = undefined
    this._networkType = undefined
    this._lastNetworkReadAt = undefined
    this._sessionOwner = ''
  },
  stopRecovery() {
    clearTimeout(this._networkTimer)
    this._networkTimer = null
    this.resetRetry('config')
    this.resetRetry('sessions')
  },
  resetRetry(section) {
    const state = this._retry && this._retry[section]
    if (state) {
      clearTimeout(state.timer)
      delete this._retry[section]
    }
  },
  retryLater(section, error) {
    if (!transient(error)) {
      this.resetRetry(section)
      return
    }
    if (!this._visible || this._connected === false || this._networkTimer) return
    if (!this._retry) this._retry = {}
    const state = this._retry[section] || (this._retry[section] = { count: 0, timer: null })
    if (state.timer || state.count >= RETRY_DELAYS.length) return
    state.timer = setTimeout(() => {
      state.timer = null
      if (!this._visible || this._connected === false) return
      if (section === 'config') this.loadConfig(true)
      else this.loadSessions()
    }, RETRY_DELAYS[state.count++])
  },
  networkChanged() {
    if (this._networkTimer) return
    const elapsed = this._lastNetworkReadAt == null ? Infinity : Date.now() - this._lastNetworkReadAt
    this.resetRetry('config')
    this.resetRetry('sessions')
    const verify = () => {
      this._networkTimer = null
      if (!this._visible || !this._connected) return
      this._lastNetworkReadAt = Date.now()
      this._reconnect = (this._reconnect || 0) + 1
      // Even if the old link was healthy, validate the new one with a real GET.
      if (!this._configTask) this.loadConfig(true)
      if (this.data.sessionState === 'error') this.loadSessions()
    }
    if (elapsed >= 0 && elapsed < NETWORK_SWITCH_COOLDOWN) {
      this.setData({ configState: 'loading', configError: '' })
      this._networkTimer = setTimeout(verify, NETWORK_SWITCH_COOLDOWN - elapsed)
    } else verify()
  },
  retryConfig() {
    this.resetRetry('config')
    return this.loadConfig(true)
  },
  chooseConnection() {
    const current = this.data.developerConnection
    if (!this._visible || this._connectionDialog || !current || current !== api.developerConnection() ||
        this.data.sessionState !== 'guest' || api.token()) return
    const dialog = this._connectionDialog = {}
    const local = current === 'local'
    wx.showModal({
      title: local ? '切回正式服务？' : '连接本机只读服务？',
      content: local ? '恢复使用 management.astrogate.online，重新验证小程序接口。'
        : '将通过本机 127.0.0.1:18083 登录并查询 220 的历史记录，不支持新报价。请先确认本机代理由你启动。',
      confirmText: local ? '切回正式' : '连接只读',
      success: ({ confirm }) => {
        if (!confirm || this._connectionDialog !== dialog || !this._visible || this.data.sessionState !== 'guest') return
        try {
          if (!api.switchDeveloperConnection(current)) return
        } catch (_) {
          wx.showToast({ title: '切换失败，请重新打开首页', icon: 'none' })
          return
        }
        this.stopRecovery()
        this._configTask = null
        this.setData({ developerConnection: api.developerConnection(), mode: '', shared: true, authNotice: '' })
        this.retryConfig()
      },
      complete: () => { if (this._connectionDialog === dialog) this._connectionDialog = null },
    })
  },
  retrySessions() {
    this.resetRetry('sessions')
    return this.loadSessions()
  },
  load() {
    return Promise.all([this.loadConfig(), this.loadSessions()])
  },
  loadConfig(force = false) {
    if (this._configTask) return this._configTask
    const epoch = this._reconnect
    this.setData({ configState: 'loading', configError: '', quoteReady: false, motorcycleReady: false })
    const task = Promise.resolve().then(() => getApp().loadConfig(force)).then((value) => {
      if (this._configTask !== task) return
      this.resetRetry('config')
      const shared = api.sharedConfig(value)
      this.setData({ mode: value.mode, configState: 'ready', shared,
        motorcycleReady: motorcycle.sharedOrigin(config.apiTarget) && motorcycle.visibleConfig(value, api.isWorkbenchCustomer()),
        quoteReady: shared && visibleConfig(value, api.isWorkbenchCustomer()) })
    }).catch((error) => {
      if (this._configTask !== task) return
      this.setData({ mode: '', configState: 'error', configError: api.homeError(error) })
      if (epoch === this._reconnect) this.retryLater('config', error)
    }).finally(() => {
      if (this._configTask !== task) return
      this._configTask = null
      // Reconnect may arrive while the old, offline request is still timing out.
      if (epoch !== this._reconnect && this._connected) return this.loadConfig(true)
    })
    this._configTask = task
    return task
  },
  loadSessions() {
    if (api.isShared()) {
      this.resetRetry('sessions')
      this._sessionsTask = null
      this._sessionOwner = ''
      this.setData({ shared: true, loggedIn: true, sessions: [], sessionState: 'shared',
        sessionError: '', authNotice: '' })
      return Promise.resolve()
    }
    const owner = api.token()
    if (!owner) {
      this.resetRetry('sessions')
      this._sessionsTask = null
      this._sessionOwner = ''
      this.setData({
        loggedIn: false, sessions: [], sessionError: '', sessionState: 'guest',
        authNotice: (this.data.loggedIn && this._visible) ? '登录状态已失效，请重新登录' : this.data.authNotice,
      })
      return Promise.resolve()
    }
    if (this._sessionsTask && this._sessionOwner === owner) return this._sessionsTask
    const epoch = this._reconnect
    if (this._sessionOwner !== owner) {
      this.resetRetry('sessions')
      this.setData({ sessions: [] })
    }
    this._sessionOwner = owner
    this.setData({ loggedIn: true, sessionState: 'loading', sessionError: '', authNotice: '' })
    const task = api.get('/sessions?page=1&size=3').then((result) => {
      if (this._sessionsTask !== task || owner !== api.token()) return
      this.setData({ sessions: recentSessions(result), sessionState: 'ready' })
      this.resetRetry('sessions')
    }).catch((error) => {
      if (this._sessionsTask !== task || owner !== api.token()) return
      this.setData({ sessionState: 'error', sessionError: api.homeError(error) })
      if (epoch === this._reconnect) this.retryLater('sessions', error)
    }).finally(() => {
      if (this._sessionsTask !== task) return
      this._sessionsTask = null
      if (owner !== api.token() || (epoch !== this._reconnect && this._connected && this.data.sessionState === 'error'))
        return this.loadSessions()
    })
    this._sessionsTask = task
    return task
  },
  start(event) {
    if (!auth.ensureLogin()) return
    const type = event.currentTarget.dataset.type
    if (api.isShared()) {
      if (type === 'MOTORCYCLE' && this.data.motorcycleReady && this.data.configState === 'ready' &&
          !this.data.offline && motorcycle.sharedOrigin(config.apiTarget) &&
          motorcycle.visibleConfig(getApp().globalData.config, api.isWorkbenchCustomer())) {
        wx.navigateTo({ url: '/pages/shared-motorcycle/index' })
        return
      }
      if (type !== 'CAR' || !this.data.quoteReady || this.data.configState !== 'ready' || this.data.offline ||
          !visibleConfig(getApp().globalData.config, api.isWorkbenchCustomer())) {
        wx.showToast({ title: '此车型暂未开放报价', icon: 'none' })
        return
      }
      wx.navigateTo({ url: '/pages/shared-quote/index' })
      return
    }
    wx.navigateTo({ url: '/pages/assistant/index?type=' + type })
  },
  resume(event) {
    if (api.isShared()) {
      wx.navigateTo({ url: '/pages/shared-history/index' })
      return
    }
    if (auth.ensureLogin())
      wx.navigateTo({
        url:
          '/pages/assistant/index?id=' +
          encodeURIComponent(event.currentTarget.dataset.id),
      })
  },
  login() {
    wx.navigateTo({ url: '/pages/login/index' })
  },
  openGuide() {
    wx.navigateTo({ url: '/pages/info/index?type=guide' })
  },
})
