const api = require('../../utils/api')
const auth = require('../../utils/auth')
const media = require('../../utils/media')
const quote = require('../../utils/shared-quote')
const { BASE, fields, modes, modeLabels, snapshot, validId, uuid } = quote
const confirm = (title, content, confirmText = '确认') => new Promise(resolve =>
  wx.showModal({ title, content, confirmText, success: r => resolve(!!r.confirm), fail: () => resolve(false) }))
const empty = () => ({
  form: {}, mode: 'COMPULSORY', dirty: false, version: 0, draftId: '', stale: false,
  detail: null, choices: [], catalogError: '', candidates: [], images: 0, pending: false,
  message: '', account: null, expanded: false,
})
const validList = rows => Array.isArray(rows) && rows.every(row => validId(row?.id))
const validName = value => typeof value === 'string' && !!value.trim()

Page({
  data: {
    ...empty(), fields, modes, modeLabels, organizations: [], org: null, accounts: [], attempts: [], drafts: [],
    busy: false, ready: false, error: '', showPrivacy: false, allowOcr: false, personal: false,
  },
  onLoad(options = {}) {
    this._owner = api.token()
    this._target = api.targetKey()
    this._personal = api.isWorkbenchCustomer()
    this._active = true
    this._off = api.onAuthChange(() => this.retire())
    if (!auth.ensureLogin() || !api.isShared()) return this.retire()
    return this.run(async () => {
      const config = await getApp().loadConfig(true)
      if (!this.current()) return
      if (!quote.visibleConfig(config, this._personal)) throw new Error('当前服务尚未开放泰康报价')
      const user = await api.get('/auth/me')
      if (!this.current()) return
      if ((user?.workbenchCustomer === true) !== this._personal || !quote.canQuote(user, config))
        throw new Error('当前账号没有泰康报价权限')
      const namespace = this._personal ? 'tk.shared.workbench.quote' : 'tk.shared.quote'
      this._marker = [namespace, this._target, user.tenant.id, user.userId].join(':')
      this.setData({ personal: this._personal, allowOcr: quote.canArchiveDocuments(config, this._personal) })
      const rows = await api.get(BASE + '/organizations')
      if (!this.current()) return
      if (this._personal && (!validList(rows) || rows.length !== 1 || !validName(rows[0].name)))
        throw new Error('未能确认本人报价工作台，请联系管理员')
      if (!validList(rows) || !rows.length) throw new Error('暂无可报价的组织')
      this.setData({ organizations: rows })
      if (options.id !== undefined) {
        await this.readAttempt(options.id)
        if (this.current()) this.setData({ ready: true })
        return
      }
      const pending = this.marker()
      const preferred = this._personal ? rows[0].id : pending?.organizationId || user.primaryOrganization?.id
      await this.loadOrganization(rows.find(row => row.id === preferred) || rows[0])
      if (!this.current()) return
      this.setData({ ready: true })
      if (pending) await this.recover(pending)
    })
  },
  onShow() {
    this._guide = false
    if (!this.current()) this.retire()
  },
  onHide() {
    if (!this._guide) this.rejectPrivacy()
    this._guide = false
  },
  onUnload() {
    this._active = false
    this._off?.()
    this.rejectPrivacy()
  },
  current() {
    return this._active && this._owner && this._owner === api.token() && api.isShared() &&
      this._target === api.targetKey() && this._personal === api.isWorkbenchCustomer()
  },
  retire() {
    if (!this._active) return
    this.rejectPrivacy()
    this._active = false
    this._candidates = []
    this._catalog = null
    this.setData({ ...empty(), busy: false, ready: false, org: null, personal: false, allowOcr: false,
      organizations: [], accounts: [], attempts: [], drafts: [], error: '登录状态已变化，请返回首页重新进入' })
  },
  async run(operation) {
    if (!this.current() || this.data.busy) return
    this.setData({ busy: true, error: '', message: '' })
    try { await operation() }
    catch (e) {
      if (this.current()) this.setData({ error: e.message || '操作未完成，请核对后重试' })
    } finally {
      if (this.current()) this.setData({ busy: false })
      else this.retire()
    }
  },
  marker() {
    const m = wx.getStorageSync(this._marker)
    if (!m) return null
    if (!validId(m.key) || (m.attemptId ? !validId(m.attemptId) : !validId(m.draftId)))
      throw new Error('上次报价记录不完整，请联系管理员核对')
    return m
  },
  async loadOrganization(org) {
    if (this._personal && org.id !== this.data.organizations[0]?.id) throw api.invalidResponse()
    const query = '?organizationId=' + org.id
    const [accounts, attempts, drafts] = await Promise.all([
      api.get(BASE + '/accounts' + query), api.get(BASE + query), api.get(BASE + '/drafts' + query),
    ])
    if (!this.current()) return
    if (![accounts, attempts, drafts].every(validList)) throw api.invalidResponse()
    if (this._personal && (accounts.some(row => !validName(row.accountCode)) ||
        new Set(accounts.map(row => row.id)).size !== accounts.length ||
        new Set(accounts.map(row => row.accountCode.trim())).size !== accounts.length))
      throw new Error('本人报价账号信息不完整或重复，请联系管理员')
    this._candidates = []
    this._catalog = null
    this.setData({ ...empty(), org,
      accounts: this._personal ? accounts.map(({ id, accountCode }) => ({ id, accountCode })) : accounts,
      attempts, drafts, pending: !!this.marker() })
  },
  editable() {
    return this.current() && this.data.ready && !this.data.busy && !this.data.detail && !this.data.pending
  },
  async discard() {
    return !this.data.dirty || await confirm('放弃未保存的修改？', '保留已保存的草稿，放弃本页还没保存的修改。')
  },
  changeOrganization(e) {
    const org = this.data.organizations[e.detail.value]
    if (this._personal || !this.editable() || !org || org.id === this.data.org.id) return
    return this.run(async () => {
      if (await this.discard() && this.current()) await this.loadOrganization(org)
    })
  },
  changeAccount(e) {
    const account = this.data.accounts[e.detail.value]
    if (this.editable() && account) this.setData({ account })
  },
  changeMode(e) {
    const mode = e.currentTarget.dataset.mode
    if (this.editable() && modes.includes(mode) && mode !== this.data.mode)
      this.setData({ mode, dirty: true, message: '' })
  },
  toggleMore() { this.setData({ expanded: !this.data.expanded }) },
  input(e) {
    const key = e.currentTarget.dataset.key
    if (this.editable() && fields.some(row => row.key === key))
      this.setData({ form: { ...this.data.form, [key]: e.detail.value }, dirty: true, message: '' })
  },
  openDraft(e) {
    const id = e.currentTarget.dataset.id
    if (!this.editable() || !validId(id) || !this.data.drafts.some(d => d.id === id)) return
    return this.run(async () => {
      if (!await this.discard() || !this.current()) return
      const draft = await api.get(BASE + '/drafts/' + id)
      if (!this.current()) return
      if (draft.id !== id || draft.organizationId !== this.data.org.id) throw api.invalidResponse()
      if (draft.attemptId) return this.readAttempt(draft.attemptId)
      const next = quote.readDraft(draft, id, this.data.org.id)
      const docs = this.data.allowOcr ? await api.get(BASE + '/drafts/' + id + '/documents') : []
      if (!this.current()) return
      if (!validList(docs)) throw api.invalidResponse()
      this._candidates = docs.flatMap((doc, i) => quote.candidates(doc.receipt, i))
      this.setData({ ...empty(), ...next, expanded: true, images: docs.length })
      this.showCandidates()
    })
  },
  saveDraft() {
    if (!this.editable() || this.data.stale) return
    return this.run(() => this.save())
  },
  async save() {
    const { org, version, draftId, mode, form } = this.data
    const id = draftId || await uuid()
    if (!this.current()) return
    this.setData({ draftId: id })
    const fields = snapshot(form)
    try {
      const result = await api.post(BASE + '/drafts/' + id, {
        organizationId: org.id, mode, fields, expectedVersion: version,
      })
      if (!this.current()) return
      const saved = quote.readDraft(result, id, org.id)
      if (saved.version < version || saved.mode !== mode || JSON.stringify(fields) !== JSON.stringify(saved.form))
        throw api.invalidResponse()
      this.setData({ ...saved, message: '已保存资料 · 版本 ' + saved.version,
        drafts: [{ id, version: saved.version }, ...this.data.drafts.filter(d => d.id !== id)] })
    } catch (e) {
      if (e.status === 409 && this.current()) {
        this.setData({ stale: true })
        throw new Error('资料版本已变化，请重新打开草稿核对')
      }
      throw e
    }
  },
  prepare() {
    if (!this.editable() || this.data.stale) return
    return this.run(async () => {
      const { org, account, form, mode, dirty, version } = this.data
      const fields = snapshot(form)
      if (!account || !this.data.accounts.some(a => a.id === account.id)) throw new Error('请选择泰康报价账号')
      if (!fields.licenseNo && !fields.vin) throw new Error('请填写车牌号或车架号')
      if (this.marker()) return this.recover(this.marker())
      if (dirty || !version) await this.save()
      if (!this.current()) return
      const { draftId, version: savedVersion } = this.data
      if (!await confirm('确认创建泰康原单？', org.name + ' · ' + account.accountCode + ' · ' +
          modeLabels[modes.indexOf(mode)] + '\n请核对版本 ' + savedVersion +
          ' 的资料。确认后将建立保司原单并读取本车目录，暂不算费。', '确认建单') || !this.current()) return
      const key = await uuid()
      await this.submit({ key, draftId, organizationId: org.id }, BASE, {
        organizationId: org.id, accountId: account.id, draftId, mode, fields,
        expectedVehicleRevision: savedVersion, confirmSupplierOriginalOrder: true,
      })
    })
  },
  chooseCoverage(e) {
    if (!this.current() || this.data.busy || this.data.pending) return
    const choices = this.data.choices.slice(), index = Number(e.currentTarget.dataset.index)
    const row = choices[index], selected = row?.options[e.detail.value]
    if (!selected) return
    choices[index] = { ...row, selected }
    this.setData({ choices, error: '' })
  },
  submitCoverage() {
    const { detail, choices, pending, catalogError } = this.data
    if (detail?.status !== 'WAITING_WEB_COVERAGE' || pending || catalogError) return
    return this.run(async () => {
      const changes = quote.coverageText(this._catalog, choices)
      if (!await confirm('确认按原单算费？', detail.modeLabel + ' · 不含驾乘险\n请核对本车险种及保额。确认后仅提交一次报价，不核保、不支付。', '确认报价') || !this.current()) return
      const key = await uuid()
      await this.submit({ key, attemptId: detail.id }, BASE + '/' + detail.id + '/coverage', {
        changes, expectedVersion: detail.version,
      })
    })
  },
  async submit(marker, path, payload) {
    if (!this.current()) return
    if (this.marker()) throw new Error('已有请求待核实，请先查询原报价')
    // Only opaque lookup IDs survive process death. No form, document, or session token.
    const markerSlot = this._marker
    wx.setStorageSync(markerSlot, marker)
    if (this.marker()?.key !== marker.key) throw new Error('无法保存本次请求编号，已停止发送')
    this.setData({ pending: true })
    try {
      const result = await api.post(path, { ...payload, idempotencyKey: marker.key, confirmed: true }, 90000)
      if (this.current()) this.accept(result, marker.attemptId, marker)
    } catch (e) {
      // A failed preflight can finish after unload or logout. Only release this request's original slot.
      if (api.quoteWasNotSent(e, marker.key)) {
        if (wx.getStorageSync(markerSlot)?.key === marker.key) wx.removeStorageSync(markerSlot)
        if (this.current() && this._marker === markerSlot) this.setData({ pending: !!this.marker() })
        throw e
      }
      if (!this.current()) return
      if ([400, 403, 409].includes(e.status) && this.marker()?.key === marker.key) {
        wx.removeStorageSync(this._marker)
        this.setData({ pending: false, stale: e.status === 409, catalogError: e.status === 409 ? '请刷新原单后重新核对' : '' })
        if (e.status === 409) throw new Error('版本已变化，请重新读取原单或草稿')
        throw e
      }
      throw new Error('没有收到确定回执，请查询原报价，不要重复提交')
    }
  },
  accept(value, id, marker) {
    const detail = quote.receipt(value, id, marker?.draftId)
    const waiting = detail.status === 'WAITING_WEB_COVERAGE'
    const result = waiting ? quote.catalog(value) : { options: [] }
    this._catalog = waiting && !result.error ? { mode: detail.mode, coverageOptions: value.coverageOptions } : null
    this._candidates = []
    // A GET still showing an unsubmitted plan cannot prove a lost POST was rejected.
    if (marker && !(marker.attemptId && waiting) && this.marker()?.key === marker.key)
      wx.removeStorageSync(this._marker)
    this.setData({ ...empty(), detail, choices: result.options, catalogError: result.error || '', pending: !!this.marker() })
  },
  async recover(marker) {
    if (!marker || !this.current()) return
    this.setData({ pending: true })
    const path = marker.attemptId ? '/' + marker.attemptId : '/idempotency/' + marker.key
    const value = await api.get(BASE + path)
    if (this.current()) this.accept(value, marker.attemptId, marker)
  },
  async readAttempt(id) {
    if (!validId(id)) throw new Error('报价编号无效')
    const value = await api.get(BASE + '/' + id)
    if (!this.current()) return
    const marker = this.marker()
    this.accept(value, id, marker?.attemptId === id ? marker : null)
  },
  showAttempt(e) {
    const id = e.currentTarget.dataset.id
    if (!this.editable() || !this.data.attempts.some(a => a.id === id)) return
    return this.run(async () => {
      if (await this.discard() && this.current()) await this.readAttempt(id)
    })
  },
  refresh() {
    return this.run(() => this.data.pending ? this.recover(this.marker()) : this.readAttempt(this.data.detail.id))
  },
  independent() {
    if (!this.data.detail || this.data.pending) return
    return this.run(async () => {
      if (!await confirm('新建独立报价？', '原单保持不变，不复制旧资料。请重新选择账号并核对资料。') || !this.current()) return
      this._catalog = null
      await this.loadOrganization(this.data.org || this.data.organizations[0])
    })
  },
  showCandidates() {
    this.setData({ candidates: this._candidates.map(({ value, ...row }) => row) })
  },
  adopt(e) {
    const row = this._candidates?.[e.currentTarget.dataset.index]
    if (!this.editable() || !row?.value) return
    this.setData({ form: { ...this.data.form, [row.key]: row.value }, dirty: true, expanded: true })
  },
  recognize() {
    if (!this.editable() || !this.data.allowOcr || this.data.stale) return
    return this.run(async () => {
      const { draftId, version, dirty, images } = this.data
      if (!validId(draftId) || !Number.isSafeInteger(version) || version < 1 || dirty)
        throw new Error('请先保存资料，再发送证件')
      const source = await media.selectSource()
      if (!source || !this.current()) return
      const files = await media.chooseImages(source)
      if (!files.length || !this.current()) return
      if (images + files.length > 8) throw new Error('每笔最多 8 张证件')
      if (!await confirm('发送 ' + files.length + ' 张证件？', '原图和识别结果会保存在本笔草稿。', '发送识别')) return
      for (const file of files) {
        if (!this.current()) return
        const body = await quote.imageBody(file)
        const imageId = await uuid()
        if (!this.current()) return
        const path = BASE + '/drafts/' + draftId + '/documents/' + imageId
        body.expectedVersion = this.data.version
        try {
          const result = await api.post(path, body, 175000)
          if (!this.current()) return
          if (result?.id !== imageId || result.draftVersion !== body.expectedVersion + 1)
            throw new Error('证件版本已变化，请重新打开草稿')
          const next = quote.candidates(result.receipt, this.data.images)
          this._candidates.push(...next)
          this.setData({ images: this.data.images + 1, version: result.draftVersion,
            message: next.length ? '识别结果请逐项核对' : '未取得可用字段，请手动填写' })
          this.showCandidates()
        } catch (error) {
          // No draft mutation can have occurred when the upload never left the client.
          if (this.current() && !api.writeWasNotSent(error, path)) this.setData({ stale: true })
          throw error
        }
      }
    })
  },
  requestPrivacyDecision(resolve) {
    if (!this.current() || !this.data.allowOcr || !this.data.busy) return resolve({ event: 'disagree' })
    if (!this._privacy) this._privacy = new Set()
    this._privacy.add(resolve)
    this.setData({ showPrivacy: true })
  },
  openPrivacyContract() {
    if (!wx.openPrivacyContract) return
    this._guide = true
    wx.openPrivacyContract({ fail: () => { this._guide = false } })
  },
  acceptPrivacy(event) {
    const buttonId = event.currentTarget?.id
    const pages = getCurrentPages()
    if (!this.current() || !this.data.showPrivacy || buttonId !== 'quote-privacy' || pages[pages.length - 1] !== this) return
    this.finishPrivacy({ event: 'agree', buttonId })
  },
  rejectPrivacy() { this.finishPrivacy({ event: 'disagree' }) },
  finishPrivacy(answer) {
    if (!this._privacy) return
    const pending = this._privacy
    this._privacy = null
    for (const resolve of pending) {
      try { resolve(answer) } catch (_) { /* release the other pending decisions */ }
    }
    if (this._active && !this._privacy) this.setData({ showPrivacy: false })
  },
})
