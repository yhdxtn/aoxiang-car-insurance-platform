const api = require('../../utils/api')
const auth = require('../../utils/auth')
const config = require('../../config')
const { uuid, validId } = require('../../utils/shared-quote')
const bike = require('../../utils/shared-motorcycle')
const { BASE } = bike

const confirm = (title, content, confirmText) => new Promise(resolve => wx.showModal({
  title, content, confirmText, success: r => resolve(r.confirm === true), fail: () => resolve(false),
}))
const blank = () => ({
  accounts: [], account: null, form: {}, color: '', ready: false, detail: null, waiting: false, pending: false,
  mayStart: false,
})
function same(a, b) {
  return a?.key === b?.key && a?.id === b?.id && a?.selectionKey === b?.selectionKey &&
    a?.version === b?.version && a?.status === b?.status
}
function hint(e) {
  if (e.code === 'QUOTE_DISABLED') return '泰康摩托报价暂未开放'
  if (e.status === 403) return '当前账号或工号无权操作'
  if (e.status === 400) return '资料校验未通过，请核对后重试'
  if (e.status === 409) return '原单状态或报价额度已变化，请查询原单核对'
  if (e.status === 404) return '暂未查到原单，请稍后再查或联系管理员'
  return api.homeError(e)
}

Page({
  data: {
    ...blank(), sections: bike.sections, colors: bike.colors, commands: bike.commands, vehicleType: bike.vehicleType,
    busy: false, error: '',
  },
  onLoad() {
    this._owner = api.token()
    this._target = api.targetKey()
    this._active = true
    this._off = api.onAuthChange(() => this.retire())
    if (!auth.ensureLogin() || !this.current()) return this.retire()
    return this.run(async () => {
      const settings = await getApp().loadConfig(true).catch(e => { throw new Error(hint(e)) })
      if (!this.current()) return
      if (!bike.visibleConfig(settings, api.isWorkbenchCustomer())) throw new Error('泰康摩托报价暂未开放')
      const user = await this.read('/auth/me')
      if (!this.current()) return
      if (!bike.canQuote(user)) throw new Error('仅本人工作台可使用泰康摩托报价')
      this._slot = ['tk.shared.workbench.motorcycle', this._target, user.tenant.id, user.userId].join(':')
      const marker = this.marker()
      if (!marker) return this.loadAccounts()
      // Query a pending order even if the customer's account assignment has since changed.
      this.setData({ ready: true, pending: true })
      await this.recover(marker)
    })
  },
  onShow() { if (!this.current()) this.retire() },
  onUnload() {
    this._active = false
    this._off?.()
  },
  current() {
    return this._active && this._owner && this._owner === api.token() && this._target === api.targetKey() &&
      api.isWorkbenchCustomer() && bike.sharedOrigin(config.apiTarget)
  },
  retire() {
    if (!this._active) return
    this._active = false
    this._off?.()
    this.setData({ ...blank(), busy: false, error: '登录或连接已变化，请返回首页重新进入' })
  },
  async run(operation) {
    if (!this.current()) return this.retire()
    if (this.data.busy) return
    this.setData({ busy: true, error: '' })
    try { await operation() }
    catch (e) {
      if (this.current()) this.setData({ error: e.message || '操作未完成，请稍后重试' })
    } finally {
      if (this.current()) this.setData({ busy: false })
      else this.retire()
    }
  },
  async read(path) {
    try { return await api.get(path) } catch (e) { throw new Error(hint(e)) }
  },
  async loadAccounts() {
    const rows = await this.read(BASE + '/accounts')
    if (!this.current()) return
    if (!Array.isArray(rows) || rows.some(row => !validId(row?.id) ||
        typeof row.accountCode !== 'string' || !row.accountCode.trim()) ||
        new Set(rows.map(row => row.id)).size !== rows.length ||
        new Set(rows.map(row => row.accountCode.trim())).size !== rows.length)
      throw new Error('泰康摩托账号信息有误，请联系管理员')
    this.setData({ ...blank(), ready: true, accounts: rows.map(({ id, accountCode }) => ({ id, accountCode })) })
  },
  editable() {
    return this.current() && this.data.ready && !this.data.busy && !this.data.detail && !this.data.pending
  },
  changeAccount(e) {
    const account = this.data.accounts[e.detail.value]
    if (this.editable() && account) this.setData({ account, error: '' })
  },
  chooseCommand(e) {
    const commandTotal = e.currentTarget.dataset.command
    if (this.editable() && bike.commands.includes(commandTotal))
      this.setData({ form: { ...this.data.form, commandTotal }, error: '' })
  },
  changeColor(e) {
    const color = bike.colors[e.detail.value]
    if (this.editable() && color)
      this.setData({ form: { ...this.data.form, colorCode: color.code }, color: color.name, error: '' })
  },
  input(e) {
    const key = e.currentTarget.dataset.key
    if (this.editable() && bike.fields.some(row => row.key === key))
      this.setData({ form: { ...this.data.form, [key]: e.detail.value }, error: '' })
  },
  marker() {
    const marker = wx.getStorageSync(this._slot)
    if (!marker) return null
    if (!validId(marker.key) || (marker.id !== undefined && !validId(marker.id)) ||
        (marker.selectionKey !== undefined && (!validId(marker.selectionKey) || !marker.id)))
      throw new Error('上次请求编号不完整，请联系管理员核对')
    if (marker.id) bike.receipt(marker, marker.id)
    return marker
  },
  store(previous, next) {
    if (!same(this.marker(), previous)) throw new Error('原单已变化，请重新进入查询')
    try {
      // Persist opaque lookup keys and the latest verified stage only, never form data or an account.
      if (next) wx.setStorageSync(this._slot, next)
      else wx.removeStorageSync(this._slot)
      if (!same(this.marker(), next)) throw new Error()
    } catch (_) { throw new Error('无法保存请求编号，请检查微信存储后重新进入') }
  },
  prepare() {
    if (!this.editable()) return
    return this.run(async () => {
      const { account, accounts, form } = this.data
      if (!account || !accounts.some(row => row.id === account.id)) throw new Error('请选择本人泰康摩托账号')
      const fields = bike.snapshot(form)
      const previous = this.marker()
      if (previous && !same(previous, this._previous)) return this.recover(previous)
      if (!await confirm('已核对，创建泰康原单？', account.accountCode + ' · 指令 ' + fields.commandTotal +
          '\n请确认是已登记的个人普通二轮摩托车，车主及车辆资料与证件一致。确认后冻结资料版本 1 并创建保司原单，暂不算费。',
        '确认建单') || !this.current()) return
      const key = await uuid()
      await this.submit(previous, { key }, BASE, { accountId: account.id, fields, confirmSupplierOriginalOrder: true })
    })
  },
  submitCoverage() {
    const { detail, pending, waiting } = this.data
    if (!waiting || pending || detail?.status !== 'WAITING_WEB_COVERAGE' || detail.version !== 1) return
    return this.run(async () => {
      const previous = this.marker()
      if (!previous || previous.id !== detail.id || previous.selectionKey ||
          previous.status !== detail.status || previous.version !== detail.version)
        throw new Error('请先查询原单再确认')
      if (!await confirm('按原单计算交强险？', '原单尾号 ' + detail.id.slice(-8) +
          ' · 资料版本 1\n只报交强险，车船税以保司实际回执为准。不核保、不开码、不支付。', '确认报价') ||
          !this.current()) return
      const selectionKey = await uuid()
      await this.submit(previous, { ...previous, selectionKey }, BASE + '/' + detail.id + '/coverage',
        { expectedVersion: 1 })
    })
  },
  async submit(previous, marker, path, payload) {
    if (!this.current()) return
    const slot = this._slot
    this.store(previous, marker)
    this.setData({ pending: true })
    const key = marker.selectionKey || marker.key
    try {
      const response = await api.post(path, { ...payload, idempotencyKey: key, confirmed: true }, 90000)
      if (this.current()) this.accept(marker, response)
    } catch (e) {
      // A local preflight failure is authoritative even after logout. A timeout or stale GET is not.
      const unsent = api.writeWasNotSent(e, key)
      const rejected = [400, 403].includes(e.status) || (e.status === 409 && marker.selectionKey)
      if ((unsent || rejected) && same(wx.getStorageSync(slot), marker)) {
        if (previous) wx.setStorageSync(slot, previous)
        else wx.removeStorageSync(slot)
        if (!this.current()) return
        this.setData({ pending: false, waiting: !!marker.selectionKey && e.status !== 409 })
        throw new Error(hint(e))
      }
      if (this.current()) this.setData({ form: {}, account: null, color: '' })
      throw new Error('没有收到确定回执，请查询原报价，不要重复提交')
    }
  },
  accept(marker, response) {
    const detail = bike.receipt(response, marker.id)
    if (marker.id && (detail.version < marker.version ||
        (detail.version === marker.version && detail.status !== marker.status)))
      throw new Error('收到旧状态，请稍后再查询原单')
    const next = { key: marker.key, id: detail.id, status: detail.status, version: detail.version }
    if (marker.selectionKey) next.selectionKey = marker.selectionKey
    this.store(marker, next)
    const waiting = detail.status === 'WAITING_WEB_COVERAGE'
    this.setData({ ...blank(), ready: true, detail, pending: waiting && !!next.selectionKey,
      waiting: waiting && !next.selectionKey, mayStart: ['QUOTED', 'FAILED', 'MANUAL_REVIEW'].includes(detail.status) })
  },
  async recover(marker) {
    if (!marker) throw new Error('缺少原单编号，请返回首页重新进入')
    const suffix = marker.id ? '/' + marker.id : '/idempotency/' + marker.key
    const response = await this.read(BASE + suffix)
    if (this.current()) this.accept(marker, response)
  },
  refresh() {
    if (!this.data.ready || (!this.data.pending && !this.data.detail)) return
    return this.run(() => this.recover(this.marker()))
  },
  independent() {
    if (!this.data.mayStart || this.data.pending || !this.data.detail) return
    return this.run(async () => {
      const previous = this.marker()
      if (previous?.id !== this.data.detail.id || previous.status !== this.data.detail.status)
        throw new Error('请先查询原单再确认')
      if (!await confirm('新建独立报价？', '原单不变，不复制资料。请重新选择账号和指令，核对后再建单。',
        '新建报价') || !this.current()) return
      this._previous = previous
      await this.loadAccounts()
    })
  },
})
