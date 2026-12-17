const api = require('../../utils/api')
Page({
  data: {
    loading: true,
    submitting: false,
    error: '',
    allowDemoLogin: false,
    agreed: false,
    username: 'customer',
    password: '',
    showAccount: false,
    shared: false,
    configError: false,
  },
  async onLoad() {
    try {
      const config = await getApp().loadConfig(true)
      this._loginTarget = api.targetKey()
      const shared = api.sharedConfig(config)
      this.setData({
        shared, showAccount: shared, username: shared ? '' : 'customer',
        configError: false, error: '',
        allowDemoLogin: config.mode === 'demo' && config.allowDemoLogin,
      })
    } catch (error) {
      this.setData({ error: api.homeError(error), configError: true })
    } finally {
      this.setData({ loading: false })
    }
  },
  reload() {
    if (this.data.loading) return
    this.setData({ loading: true, password: '' })
    return this.onLoad()
  },
  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },
  showPrivacy() {
    wx.navigateTo({ url: '/pages/info/index?type=privacy' })
  },
  input(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value })
  },
  toggleAccount() {
    this.setData({ showAccount: !this.data.showAccount })
  },
  async login() {
    if (this.data.submitting || this.data.shared || this.data.configError) return
    if (!this.data.agreed) {
      this.setData({ error: '请阅读并同意隐私说明后登录' })
      return
    }
    this.setData({ submitting: true, error: '' })
    try {
      await api.beforeWechatLogin()
      const login = await new Promise((resolve, reject) =>
        wx.login({
          timeout: 10000,
          success: resolve,
          fail: () => reject(new Error('微信登录暂不可用，请稍后重试')),
        }),
      )
      if (!login.code) throw new Error('未获取到微信登录凭证，请重试')
      const result = await api.request(
        'POST',
        '/auth/wechat',
        {
          code: login.code,
          inviteCode: getApp().globalData.inviteCode || undefined,
        },
        false,
      )
      this.finish(result)
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ submitting: false })
    }
  },
  async accountLogin() {
    const { shared, allowDemoLogin, submitting, username, password } = this.data
    if ((!shared && !allowDemoLogin) || submitting || this.data.loading || this.data.configError) return
    if (!this._loginTarget || this._loginTarget !== api.targetKey()) {
      this.setData({ error: '服务地址已变化，请重新加载', configError: true, password: '' })
      return
    }
    if (shared && !(username.trim() && password)) {
      this.setData({ error: '请输入用户名和密码' })
      return
    }
    if (!this.data.agreed) {
      this.setData({ error: '请阅读并同意隐私说明' })
      return
    }
    this.setData({ submitting: true, error: '' })
    try {
      const result = await api.request(
        'POST',
        shared ? '/mini/auth/login' : '/auth/login',
        { username: username.trim(), password },
        false,
      )
      this.finish(result)
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ submitting: false, password: '' })
    }
  },
  finish(result) {
    if (this._loginTarget !== api.targetKey()) throw api.invalidResponse()
    getApp().setAuth(result)
    wx.showToast({ title: '登录成功', icon: 'success' })
    if (getCurrentPages().length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/home/index' })
  },
})
