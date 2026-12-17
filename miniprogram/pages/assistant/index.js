const api = require('../../utils/api')
const auth = require('../../utils/auth')
const media = require('../../utils/media')
const fmt = require('../../utils/format')
const config = require('../../config')
const flow = require('../../utils/quote-flow')
const draft = require('../../utils/ocr-draft')
const carrierCatalog = require('../../utils/carrier-catalog')
const initialVehicle = (type) => ({
  plateNo: '',
  vin: '',
  engineNo: '',
  brandModel: '',
  registerDate: '',
  issueDate: '',
  ownerName: '',
  idNumber: '',
  address: '',
  phone: '',
  vehicleType: type,
  useNature: '',
  seatCount: '',
  selectedModelCode: '',
})
Page({
  data: {
    mode: '',
    loading: true,
    busy: false,
    error: '',
    session: null,
    messages: [],
    cursor: 0,
    vehicleType: 'CAR',
    vehicleTypeLabel: '家用车',
    vehicle: {},
    vehicleSummary: {},
    hasVehicle: false,
    vehicleReviewed: false,
    stage: 1,
    showForm: false,
    showPrivacy: false,
    form: {},
    formError: '',
    ocrConflictRows: [],
    ocrReviewHint: '',
    draftNeedsSave: false,
    pendingOcrDraftCount: 0,
    recoveringOcrDrafts: false,
    ocrRecoveryNote: '',
    staleDraftRevision: false,
    messageText: '',
    aiThinking: false,
    aiAssistEnabled: true,
    selectingUploadSource: false,
    uploading: false,
    uploadProgress: null,
    uploadNote: '',
    pickerHelp: null,
    quote: null,
    quoteHistoryRefs: [],
    expandedQuoteId: '',
    showQuoteHistory: false,
    quoteError: '',
    quoting: false,
    carrierOptions: [],
    catalogUnavailable: [],
    catalogHint: '',
    carrierIndex: 0,
    platformCode: 'TAIKANG',
    selectedCarrierName: '泰康在线',
    selectedCarrierHint: '',
    quoteUncertain: false,
    checkingQuote: false,
    submittingOrder: false,
    plan: 'FULL',
    thirdPartyWan: '200',
    driverWan: '1',
    passengerWan: '1',
    medicalWan: '20',
    sessionStatus: '',
    pollPaused: false,
    canSend: true,
    isMotorcycle: false,
    isManualVehicle: false,
    doneOrder: null,
    greeting: '你好，我是你的车险助手。先上传行驶证，我来帮你整理车辆信息。',
    useNatures: [
      '家庭自用',
      '非营业货运',
      '营业货运',
      '非营业客车',
      '其他（请联系客服确认）',
    ],
  },
  onLoad(options) {
    this._options = options || {}
    this._fileCache = Object.create(null)
    this._active = true
    this._pollDeadline = Date.now() + 300000
    this.initialize()
  },
  onShow() {
    if (api.isShared()) return this.leaveLegacy()
    this._openingPrivacyGuide = false
    this._active = true
    this._pollDeadline = Date.now() + 300000
    if (this.data.session) {
      this.refresh()
      this.schedulePoll()
    } else if (!this._initializing && this._options) this.initialize()
  },
  onHide() {
    this.stopPolling()
    this.cancelOcrRecovery()
    // The official guide can temporarily cover this page; reading it is not a decision.
    if (!this._openingPrivacyGuide) this.rejectPrivacy()
    this._openingPrivacyGuide = false
  },
  onUnload() {
    this.stopPolling()
    this._disposed = true
    this.cancelOcrRecovery()
    this.rejectPrivacy()
  },
  stopPolling() {
    this._active = false
    clearTimeout(this._pollTimer)
    this._pollTimer = null
  },
  leaveLegacy() {
    if (this._leavingLegacy) return
    this._leavingLegacy = true
    this.stopPolling()
    wx.switchTab({ url: '/pages/home/index' })
  },
  async initialize() {
    if (api.isShared()) {
      this.leaveLegacy()
      return
    }
    if (this._initializing || this.data.session) return
    if (!auth.ensureLogin()) {
      this.setData({ loading: false })
      return
    }
    this._initializing = true
    this.setData({ loading: true, error: '' })
    try {
      const publicConfig = await getApp().loadConfig()
      if (api.sharedConfig(publicConfig)) return this.leaveLegacy()
      this.setData({ mode: publicConfig.mode })
      const type = ['CAR', 'TRUCK', 'MOTORCYCLE'].includes(this._options.type)
        ? this._options.type
        : 'CAR'
      let session = this._options.id
        ? await api.get('/sessions/' + encodeURIComponent(this._options.id))
        : await api.post('/sessions', { vehicleType: type })
      let carrierOptions = []
      let catalogUnavailable = []
      let catalogHint = ''
      const sessionVehicleType = session.vehicleType || type
      try {
        const catalog = await api.get('/carriers')
        const projection = carrierCatalog.project(catalog.items, sessionVehicleType)
        carrierOptions = projection.ready
        catalogUnavailable = projection.unavailable
        catalogHint = carrierCatalog.hint(catalogUnavailable, sessionVehicleType)
      } catch {}
      this.setData({ carrierOptions, catalogUnavailable, catalogHint })
      if (session.vehicleType === 'TRUCK' && session.status === 'BOT')
        session = await api.post('/sessions/' + session.id + '/handoff', {
          reason: '货车车型与用途需要人工核验',
        })
      this.applySession(session)
      this._options.id = session.id
      await this.refreshMessages()
      this.schedulePoll()
    } catch (error) {
      auth.handleError(this, error)
    } finally {
      this._initializing = false
      this.setData({ loading: false })
    }
  },
  applySession(session) {
    const previous = this.data.session
    const changed = previous && (previous.id !== session.id || previous.vehicleRevision !== session.vehicleRevision)
    if (changed) this.cancelOcrRecovery()
    if (this._draftSid && this._draftSid !== session.id) {
      this._draftSid=null; this._ocrChoices={}; this._editedFields=null; this._reviewFields=[]; this._mergedDrafts=null; this._draftSetChanged=false
      this.setData({form:{},showForm:false,draftNeedsSave:false,staleDraftRevision:false,ocrConflictRows:[],ocrReviewHint:'',formError:''})
    } else if (this._draftSid && this._draftRevision != null && this._draftRevision !== session.vehicleRevision) {
      this.setData({staleDraftRevision:true,formError:'车辆资料已更新；旧草稿不能直接保存。'})
    }
    const vehicle = Object.assign(
      initialVehicle(session.vehicleType),
      session.vehicle || {},
    )
    const quotes = session.quotes || []
    const pending = wx.getStorageSync('tk.pendingQuote.' + session.id)
    const match = flow.matchPending(pending, quotes)
    const resolved = !!(match && flow.settled(match.status))
    const latest = quotes.find((q) => session.vehicleRevision == null || q.vehicleRevision == null || q.vehicleRevision === session.vehicleRevision)
    const current = pending ? match : latest
    const newest = current ? fmt.quote(current) : null
    const selectedCarrier =
      this.data.carrierOptions.find((item) => item.platformCode === newest?.platformCode) ||
      this.data.carrierOptions.find((item) => item.platformCode === this.data.platformCode) ||
      this.data.carrierOptions[0]
    const carrierIndex = selectedCarrier
      ? Math.max(0, this.data.carrierOptions.findIndex((item) => item.platformCode === selectedCarrier.platformCode))
      : 0
    if (newest)
      newest.expired =
        !!newest.validUntil &&
        new Date(newest.validUntil).getTime() <= Date.now()
    const uncertain = !!pending && !resolved
    if (resolved) {
      wx.removeStorageSync('tk.pendingQuote.' + session.id)
      if (pending.signature && match.status === 'QUOTED' && pending.conflict !== 'QUOTE_STATE_PENDING')
        wx.setStorageSync('tk.quotePlan.' + session.id, { id: match.id, signature: pending.signature })
    }
    const vehicleReviewed = session.vehicleRevision != null
      ? wx.getStorageSync('tk.reviewedVehicle.' + session.id) === 'v' + session.vehicleRevision
      : this._reviewedSession === session.id && this._reviewedVehicle === JSON.stringify(vehicle)
    const status = session.status
    if (
      this.data.session?.id === session.id &&
      this.data.session.status === 'WAITING' &&
      status !== 'WAITING'
    ) {
      wx.setStorageSync('tk.aiAssist.disabled.v2.' + session.id, true)
    }
    this.setData({
      session,
      pendingOcrDraftCount: Number.isSafeInteger(session.pendingOcrDraftCount) && session.pendingOcrDraftCount > 0 ? session.pendingOcrDraftCount : 0,
      ...(changed ? { ocrRecoveryNote: '' } : {}),
      vehicleType: session.vehicleType,
      vehicleTypeLabel: fmt.typeLabels[session.vehicleType] || '车辆',
      isMotorcycle: session.vehicleType === 'MOTORCYCLE',
      isManualVehicle: session.vehicleType !== 'CAR',
      vehicle,
      vehicleSummary: {
        plateNo: vehicle.plateNo,
        ownerName: vehicle.ownerName,
        useNature: vehicle.useNature,
        vin: fmt.mask(vehicle.vin, 5, 4),
        seatCount: vehicle.seatCount,
      },
      hasVehicle: !!(vehicle.plateNo || vehicle.vin || vehicle.ownerName),
      vehicleReviewed,
      stage: session.orderId
        ? 3
        : newest && newest.status === 'QUOTED'
          ? wx.getStorageSync('tk.selectedQuote.' + session.id) === newest.id
            ? 3
            : 2
          : pending || (newest && !flow.settled(newest.status)) || vehicleReviewed
            ? 2
            : 1,
      sessionStatus: fmt.statusLabels[status] || status,
      canSend: status !== 'CLOSED',
      aiAssistEnabled:
        ['BOT', 'WAITING'].includes(status) &&
        !wx.getStorageSync('tk.aiAssist.disabled.v2.' + session.id),
      quote: newest,
      quoteHistoryRefs: quotes.map(fmt.quoteReference).filter(Boolean),
      quoteError: resolved ? '' : this.data.quoteError,
      platformCode: selectedCarrier?.platformCode || newest?.platformCode || 'TAIKANG',
      carrierIndex,
      selectedCarrierName: selectedCarrier?.displayName || newest?.insurerName || '泰康在线',
      selectedCarrierHint:
        this.data.carrierOptions.length > 1
          ? '可报价平台以组织启用和当前账号配置为准。'
          : this.data.catalogHint || '当前仅已核验的在线报价通道可用。',
      quoteUncertain:
        uncertain ||
        !!(
          newest &&
          [
            'OUTCOME_UNKNOWN',
            'PROCESSING',
            'PENDING',
            'QUOTING',
            'RUNNING',
          ].includes(newest.status)
        ),
      greeting:
        session.vehicleType === 'TRUCK'
          ? '你好，货车的车型与用途需要人工核验，已为你转接客服。你可以先上传行驶证并留言。'
          : session.vehicleType === 'MOTORCYCLE'
            ? '你好，摩托车业务由人工客服协助办理。你可以先上传行驶证，客服接入后会继续为你服务。'
            : '你好，我是你的车险助手。先上传行驶证，我来帮你整理车辆信息。',
    })
  },
  async refresh() {
    if (!this.data.session || this._refreshing) return
    const sid = this.data.session.id, owner = api.token()
    const read = {}
    this._refreshing = read
    try {
      const result = await api.get('/sessions/' + encodeURIComponent(sid))
      if (this._disposed || this._refreshing !== read || this.data.session?.id !== sid ||
          api.token() !== owner || result?.id !== sid ||
          (Number.isSafeInteger(result.vehicleRevision) && result.vehicleRevision < this.data.session.vehicleRevision)) return
      this.applySession(result)
      await this.refreshMessages()
      if (this._refreshing === read) this.setData({ error: '' })
    } catch (error) {
      if (this._active && this._refreshing === read) auth.handleError(this, error)
    } finally {
      if (this._refreshing === read) this._refreshing = null
    }
  },
  async refreshMessages() {
    if (!this.data.session || this._fetchingMessages) return
    this._fetchingMessages = true
    try {
      const result = await api.get(
        '/sessions/' +
          this.data.session.id +
          '/messages?after=' +
          this.data.cursor,
      )
      const known = new Set(this.data.messages.map((item) => item.id))
      const added = (result.items || [])
        .filter(
          (item) =>
            !known.has(item.id) &&
            !(Number(item.seq) === 1 && item.role === 'ASSISTANT'),
        )
        .map((item) =>
          Object.assign({}, item, {
            user: item.role === 'USER',
            service: item.role === 'SERVICE',
            aiAssistant: item.role === 'AI_ASSISTANT',
            timeLabel: fmt.formatTime(item.createdAt),
            imagePath: this._fileCache[item.fileId] || '',
          }),
        )
      this.setData({ cursor: result.cursor || this.data.cursor })
      if (added.length) {
        this.setData({ messages: this.data.messages.concat(added) })
        this.loadMessageImages(added)
      }
    } finally {
      this._fetchingMessages = false
    }
  },
  async loadMessageImages(items) {
    for (const item of items.filter((m) => m.fileId && !m.imagePath)) {
      if (this._disposed) return
      try {
        const path = await api.download(item.fileId)
        this._fileCache[item.fileId] = path
        const index = this.data.messages.findIndex((m) => m.id === item.id)
        if (index >= 0 && !this._disposed)
          this.setData({ ['messages[' + index + '].imagePath']: path })
      } catch (_) {
        /* 保留文件卡片，用户点击时可重试授权读取。 */
      }
    }
  },
  schedulePoll() {
    clearTimeout(this._pollTimer)
    if (
      !this._active ||
      !this.data.session ||
      this.data.session.status === 'CLOSED'
    )
      return
    if (Date.now() >= this._pollDeadline) {
      this.setData({ pollPaused: true })
      return
    }
    const human = this.data.session.status !== 'BOT' || this.data.quoteUncertain
    if (!human) return
    this._pollTimer = setTimeout(
      async () => {
        if (!this._active) return
        await this.refresh()
        this.schedulePoll()
      },
      this.data.error ? 15000 : 5000,
    )
  },
  continuePolling() {
    this._pollDeadline = Date.now() + 300000
    this.setData({ pollPaused: false })
    this.refresh()
    this.schedulePoll()
  },
  async chooseUpload() {
    await this.addAttachment()
  },
  async addAttachment() {
    return this.pickAttachment()
  },
  async chooseAlbumInstead() {
    const help = this.data.pickerHelp
    if (!help?.offerAlbum || help.sessionId !== this.data.session?.id) return
    return this.pickAttachment('ALBUM')
  },
  async pickAttachment(directSource) {
    if (
      !this.data.session ||
      this._disposed ||
      this.data.recoveringOcrDrafts ||
      this.data.uploading ||
      this.data.selectingUploadSource ||
      this.data.busy ||
      !this.data.canSend
    ) return
    const sessionId = this.data.session.id
    this.setData({ selectingUploadSource: true, error: '', pickerHelp: null })
    try {
      const source = directSource || await media.selectSource()
      if (
        !source ||
        this._disposed ||
        !this.data.session ||
        this.data.session.id !== sessionId ||
        !this.data.canSend
      ) return
      await this.uploadDocument(source)
    } finally {
      this.setData({ selectingUploadSource: false })
    }
  },
  async uploadDocument(source) {
    if (!this.data.session || this.data.recoveringOcrDrafts || this.data.uploading || !this.data.canSend || !source) return
    const sid = this.data.session.id
    this.setData({ error: '', uploadNote: '', pickerHelp: null })
    let files
    try {
      files = await media.chooseImages(source)
    } catch (e) {
      if (!this._disposed && this.data.session?.id === sid && !e?.cancelled) {
        this.setData({ pickerHelp: {
          text: e?.pickerKind ? e.message : '未能打开选图器，请重试或换一种图片来源。',
          ref: e?.ref || '', settings: e?.settings === true,
          offerAlbum: e?.offerAlbum === true, sessionId: sid,
        } })
      }
      return
    }
    if (!files.length || this._disposed || this.data.session?.id !== sid || !this.data.canSend) return
    let received = 0, associated = 0
    try {
      this.setData({ uploading: true, uploadProgress: null })
      const uploaded = []
      for (const [index, file] of files.entries()) {
        const label = files.length > 1 ? '上传第 ' + (index + 1) + '/' + files.length + ' 张' : '正在上传资料'
        this.setData({ uploadNote: label + '…', uploadProgress: null })
        const metadata = await api.upload(
          sid,
          file,
          'AUTO',
          source,
          ({ totalBytesSent: bytes, totalBytesExpectedToSend: total }) => {
            const percent = Number.isFinite(bytes) && Number.isFinite(total) && total > 0
              ? Math.max(0, Math.min(100, Math.floor(bytes * 100 / total))) : null
            this.setData({ uploadProgress: percent, uploadNote: percent === 100 ? '已传输 100%，等待服务器确认…' : label + (percent == null ? '…' : ' ' + percent + '%') })
          },
        )
        if (!metadata || !metadata.id) throw new Error('未收到上传回执，请先刷新会话核对，不要重复上传。')
        received++
        this.setData({ uploadProgress: null, uploadNote: '资料已上传，正在关联会话…' })
        this._fileCache[metadata.id] = file.path
        await api.post('/sessions/' + sid + '/messages', {
          content: '已上传图片，请自动识别并整理车辆资料。',
          fileId: metadata.id,
          clientMessageId: fmt.id('file'),
        })
        uploaded.push(metadata)
        associated++
        await this.refreshMessages().catch(() => {})
      }
      if (!this.data.isManualVehicle && uploaded.length) {
        let recognized = 0
        for (let i=0;i<uploaded.length;i++) {
          this.setData({ uploadNote: '资料已上传，正在识别第 ' + (i+1) + '/' + uploaded.length + ' 张…' })
          if (await this.recognize(uploaded[i].id)) recognized++
        }
        this.setData({ uploadNote: recognized === uploaded.length ? '资料已上传并识别，请人工核对。' :
          recognized ? '资料已上传，其中 ' + recognized + '/' + uploaded.length + ' 张已识别，其余请人工核对，无需重传。' :
          '资料已上传，识别未完成。请手动核对，无需重传。' })
      } else this.setData({ uploadNote: '资料已上传，等待人工核对。' })
    } catch (error) {
      if (!error.cancelled) {
        this.setData({ uploadNote: received > associated ? '文件已上传，会话关联未确认。请刷新核对，不要重复上传。' : received ? '已上传 ' + received + ' 张，后续处理未完成。请先刷新会话核对。' : '上传未获确认，请先刷新会话核对。' })
        auth.handleError(this, error)
      }
    } finally {
      this.setData({ uploading: false, uploadProgress: null })
    }
  },
  openPhotoSettings() {
    if (!this.data.pickerHelp?.settings || typeof wx.openAppAuthorizeSetting !== 'function') return
    wx.openAppAuthorizeSetting({
      fail: () => wx.showToast({ title: '请在手机设置中找到微信权限', icon: 'none' }),
    })
  },
  async recognize(fileId) {
    const sid = this.data.session.id, revision = this.data.session.vehicleRevision, owner = api.token()
    this.setData({ busy: true })
    try {
      const result = await api.post(
        '/sessions/' + this.data.session.id + '/ocr',
        { fileId },
        90000,
      )
      if (this._disposed || this.data.session?.id !== sid || api.token() !== owner ||
          revision !== this.data.session.vehicleRevision || this.data.staleDraftRevision || !this.data.canSend || this.data.session.orderId) return false
      this.openForm()
      if (!this.data.showForm) return false
      this.mergeOcrDrafts([{ ...result, fileId }])
      if (result.status === 'RECOGNIZED' && result.vehicle) {
        wx.showToast({ title: '识别完成，请核对资料', icon: 'none' })
      } else {
        this.setData({
          error:
            result.message ||
            '这张资料暂未识别成功，请手动填写或联系人工客服。',
        })
      }
      // A failed chat refresh must not discard an OCR draft waiting for human review.
      await this.refreshMessages().catch(() => {})
      return result.status === 'RECOGNIZED' && !!result.vehicle
    } catch (error) {
      if (this._disposed || this.data.session?.id !== sid) return false
      if (error.status === 401 || !this.data.canSend) throw error
      this.setData({ error: '识别未完成，可手动填写；核对保存前不会用于报价。' })
      this.openForm()
      return false
    } finally {
      this.setData({ busy: false })
    }
  },
  mergeOcrDrafts(items) {
    let fields = this.data.form, choices = this._ocrChoices, changed = false
    const flagged = new Set(this._reviewFields)
    for (const item of items) {
      const recognized = item.status === 'RECOGNIZED' && typeof item.fileId === 'string' && !!item.fileId &&
        item.vehicle && typeof item.vehicle === 'object' && !Array.isArray(item.vehicle)
      const mark = typeof item.reviewMark === 'string' && item.reviewMark ? item.reviewMark : null
      if (recognized && this._mergedDrafts.has(item.fileId) && this._mergedDrafts.get(item.fileId) === mark) continue
      const merged = draft.merge(fields, this.data.session.vehicle, item, choices, this._editedFields)
      fields = merged.fields; choices = merged.choices; changed = true
      merged.flagged.forEach(key => flagged.add(key))
      if (recognized) this._mergedDrafts.set(item.fileId, mark)
    }
    if (!changed) return
    this._ocrChoices = choices
    this._reviewFields = [...flagged]
    this.setData({ form: fields, draftNeedsSave: true, ocrConflictRows: draft.rows(choices),
      ocrReviewHint: this._reviewFields.map(k => draft.labels[k]).join('、'), formError: '', error: '' })
  },
  cancelOcrRecovery() {
    if (!this._ocrRecovery) return
    this._ocrRecovery = null
    if (!this._disposed) this.setData({ recoveringOcrDrafts: false })
  },
  async restoreOcrDrafts(discardChangedSet = false) {
    // WXML tap handlers receive an event object; only the explicit discard action can reset a form.
    const reload = discardChangedSet === true && this._draftSetChanged === true
    const session = this.data.session
    if (this._disposed || this._active === false || this._ocrRecovery || (!reload && !this.data.pendingOcrDraftCount) ||
        !session?.id || !this.data.canSend || session.orderId || this.data.quoteUncertain || this.data.busy ||
        this.data.quoting || this.data.uploading || this.data.selectingUploadSource || this._confirmingOrder || this.data.submittingOrder) return
    if (this.data.staleDraftRevision && !reload) { this.openForm(); return }
    const revision = session.vehicleRevision, sid = session.id, owner = api.token()
    if (!owner || !Number.isSafeInteger(revision) || revision < 0) {
      this.setData({ ocrRecoveryNote: '请重新进入当前会话，刷新资料版本后再恢复。' })
      return
    }
    const read = this._ocrRecovery = {}
    const current = () => !this._disposed && this._active !== false && this._ocrRecovery === read &&
      this.data.session?.id === sid && this.data.session.vehicleRevision === revision && api.token() === owner
    this.setData({ recoveringOcrDrafts: true, ocrRecoveryNote: '' })
    try {
      const result = await api.get('/sessions/' + encodeURIComponent(sid) + '/ocr-drafts')
      if (!current() || !this.data.canSend || this.data.session.orderId || this.data.quoteUncertain || (!reload && !this.data.pendingOcrDraftCount)) return
      if (result?.vehicleRevision !== revision || !Array.isArray(result.items)) {
        const note = '草稿版本无法核实，请刷新会话后再恢复。'
        this.setData({ ocrRecoveryNote: note, ...(reload ? {formError:note} : {}) })
        return
      }
      const items = result.items.filter(item => item?.status === 'RECOGNIZED' && typeof item.fileId === 'string' &&
        item.fileId && item.vehicle && typeof item.vehicle === 'object' && !Array.isArray(item.vehicle))
      if (reload) {
        if (items.length !== result.items.length) { this.setData({ formError: '未能核实全部草稿，保留旧表单。请重试。' }); return }
        this._draftSid = null
        this._draftSetChanged = false
        this.setData({ staleDraftRevision: false, draftNeedsSave: false, pendingOcrDraftCount: items.length })
        this.openForm()
      }
      if (!result.items.length) {
        this.setData({ pendingOcrDraftCount: 0, ocrRecoveryNote: '当前版本没有待恢复的识别草稿。' })
        return
      }
      if (!items.length) { this.setData({ ocrRecoveryNote: '没有可供核对的识别结果，请刷新会话。' }); return }
      this.openForm()
      if (this.data.showForm && !this.data.staleDraftRevision) this.mergeOcrDrafts(items)
    } catch (error) {
      if (current()) {
        const note = '未能读取草稿，请刷新后重试，无需重新上传图片。'
        this.setData({ ocrRecoveryNote: note, ...(reload ? {formError:note} : {}) })
      }
      else if (error?.status === 401 && !api.token() && this._ocrRecovery === read && this.data.session?.id === sid)
        this.setData({ ocrRecoveryNote: '登录已过期，请重新登录后再恢复。' })
    } finally {
      if (this._ocrRecovery === read) this.cancelOcrRecovery()
    }
  },
  async discardStaleDraft() {
    const sid = this._draftSid, owner = api.token(), revision = this._draftRevision
    if (!this.data.staleDraftRevision || !sid || this.data.busy || this.data.quoteUncertain ||
        this.data.quoting || !this.data.canSend || this.data.session?.orderId) return
    if (this.data.session.vehicleRevision === revision) await this.refresh()
    if (this._disposed || this.data.session?.id !== sid || this._draftSid !== sid || api.token() !== owner) return
    if (this._draftSetChanged) return this.restoreOcrDrafts(true)
    if (!Number.isSafeInteger(this.data.session.vehicleRevision) || this.data.session.vehicleRevision <= revision) {
      this.setData({ formError: '尚未读到最新资料，旧草稿已保留。请稍后重试。' })
      return
    }
    this._draftSid = null
    this.setData({ staleDraftRevision: false, draftNeedsSave: false, showForm: false, form: {} })
    this.openForm()
  },
  openForm() {
    if (this.data.quoting || this.data.quoteUncertain) {
      wx.showToast({
        title: '当前报价待核查，暂不能修改车辆资料',
        icon: 'none',
      })
      return
    }
    if (this.data.session && this.data.session.orderId) {
      wx.showToast({ title: '申请已提交，请联系客服修改', icon: 'none' })
      return
    }
    const sid=this.data.session?.id
    if (this._draftSid === sid && sid) { this.setData({showForm:true}); return }
    this._draftSid=sid
    this._draftRevision=this.data.session?.vehicleRevision
    this._mergedDrafts=new Map()
    this._draftSetChanged=false
    this._ocrChoices={}; this._editedFields=new Set(); this._reviewFields=[]
    this.setData({form:Object.assign(initialVehicle(this.data.vehicleType),this.data.vehicle), showForm:true, formError:'', ocrConflictRows:[], ocrReviewHint:''})
  },
  closeForm() {
    if (!this.data.busy) this.setData({ showForm: false })
  },
  formInput(event) {
    this._editedFields?.add(event.currentTarget.dataset.field)
    this.setData({
      draftNeedsSave: true,
      ['form.' + event.currentTarget.dataset.field]: event.detail.value,
    })
  },
  chooseUse(event) {
    this._editedFields?.add('useNature')
    this.setData({
      draftNeedsSave: true,
      'form.useNature': this.data.useNatures[Number(event.detail.value)],
    })
  },
  resolveOcr(event) {
    const {key,index}=event.currentTarget.dataset
    const values=this._ocrChoices?.[key]
    if (!Array.isArray(values)) return
    const form={...this.data.form}
    if (index!==undefined && index!=='keep') {
      const n=Number(index)
      if (!Number.isInteger(n)||n<0||n>=values.length) return
      form[key]=values[n]
    }
    this._editedFields?.add(key)
    delete this._ocrChoices[key]
    this.setData({form,ocrConflictRows:draft.rows(this._ocrChoices),formError:''})
  },
  async saveVehicle() {
    if (this.data.staleDraftRevision || this.data.recoveringOcrDrafts || this.data.busy || this.data.uploading || this.data.quoting || this.data.quoteUncertain || !this.data.session || this.data.session.orderId) return
    if (this.data.ocrConflictRows.length) {
      this.setData({formError:'请先逐项核对冲突字段，再保存资料。'})
      return
    }
    const form = Object.assign({}, this.data.form)
    Object.keys(form).forEach((key) => {
      if (typeof form[key] === 'string') form[key] = form[key].trim()
    })
    form.plateNo = (form.plateNo || '').toUpperCase()
    form.vin = (form.vin || '').toUpperCase()
    form.vehicleType = this.data.vehicleType
    form.seatCount = Number(form.seatCount)
    if (!form.plateNo && !form.vin) {
      this.setData({ formError: '车牌号和车架号至少填写一项' })
      return
    }
    if (form.vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(form.vin)) {
      this.setData({ formError: '车架号需为 17 位字母与数字，不包含 I、O、Q' })
      return
    }
    if (form.idNumber && !/^[0-9]{17}[0-9Xx]$/.test(form.idNumber)) {
      this.setData({ formError: '车主身份证号应为18位' })
      return
    }
    if (form.phone && !/^1[3-9]\d{9}$/.test(form.phone)) {
      this.setData({ formError: '请输入 11 位联系人手机号' })
      return
    }
    if (!form.ownerName) {
      this.setData({ formError: '请填写车主姓名' })
      return
    }
    if (!form.useNature) {
      this.setData({ formError: '请确认车辆使用性质' })
      return
    }
    if (
      !Number.isInteger(form.seatCount) ||
      form.seatCount < 1 ||
      form.seatCount > 99
    ) {
      this.setData({ formError: '请填写 1 至 99 的核定座位数' })
      return
    }
    const sid = this.data.session.id, owner = api.token()
    // Compare against the form's original version, including a new session at v0.
    const baseline = this._draftRevision
    if (this._draftSid === sid && Number.isSafeInteger(baseline) && baseline >= 0) form.expectedVehicleRevision = baseline
    form.reviewedOcrDrafts = [...(this._mergedDrafts || [])].filter(([,mark]) => mark).map(([fileId, reviewMark]) => ({fileId, reviewMark}))
    this.setData({ busy: true, formError: '' })
    try {
      const session = await api.put(
        '/sessions/' + encodeURIComponent(sid) + '/vehicle',
        form,
      )
      if (this._disposed || this.data.session?.id !== sid || api.token() !== owner || session?.id !== sid) return
      this._refreshing = null // A poll started before this write may still return the old revision.
      this._draftSid=null; this._ocrChoices={}; this._editedFields=null; this._reviewFields=[]; this._mergedDrafts=null; this._draftSetChanged=false
      this._reviewedSession = this._reviewedVehicle = null
      wx.removeStorageSync('tk.reviewedVehicle.' + session.id)
      const sameRevision = session.vehicleRevision != null && session.vehicleRevision === this.data.session.vehicleRevision
      if (!sameRevision) wx.removeStorageSync('tk.quotePlan.' + session.id)
      wx.removeStorageSync('tk.selectedQuote.' + session.id)
      this.applySession(session)
      this.setData({ showForm: false, error: '', quote: sameRevision ? this.data.quote : null, stage: 1,
        draftNeedsSave:false, ocrConflictRows:[], ocrReviewHint:'' })
      wx.showToast({ title: '资料已保存', icon: 'success' })
      await this.refreshMessages()
    } catch (error) {
      if (this._disposed || this.data.session?.id !== sid) return
      if (error.code === 'OCR_DRAFTS_CHANGED') {
        if (api.token() !== owner) return
        this._draftSetChanged = true
        this.setData({ staleDraftRevision: true, formError: '识别草稿已变化，旧表单未保存。请点下方按钮载入最新资料，重新核对后再保存。' })
      } else if (error.code === 'VEHICLE_REVISION_CHANGED') {
        if (api.token() !== owner) return
        this.setData({ staleDraftRevision: true, formError: '资料已被其他人更新。旧草稿未保存，请载入最新资料重新核对。' })
        this._refreshing = null
        await this.refresh()
      } else auth.handleError(this, error, 'formError')
    } finally {
      this.setData({ busy: false })
    }
  },
  confirmVehicle() {
    if (!this.data.session || this.data.recoveringOcrDrafts || this.data.uploading || this.data.busy || this.data.quoting || this.data.quoteUncertain || this.data.session.orderId) return
    if (this.data.draftNeedsSave) {
      this.openForm(); this.setData({formError:'请先核对并保存正在编辑的资料。'}); return
    }
    if (this._staleRevision != null && this._staleRevision === this.data.session.vehicleRevision) {
      this.refresh()
      return
    }
    if (!this.data.hasVehicle) {
      this.openForm()
      return
    }
    this._reviewedSession = this.data.session.id
    this._reviewedVehicle = this.data.session.vehicleRevision == null ? JSON.stringify(this.data.vehicle) : null
    if (this.data.session.vehicleRevision != null)
      wx.setStorageSync('tk.reviewedVehicle.' + this.data.session.id, 'v' + this.data.session.vehicleRevision)
    this.setData({ vehicleReviewed: true, stage: 2, quoteError: '' })
    setTimeout(
      () => wx.pageScrollTo({ selector: '#plan-card', duration: 250 }),
      100,
    )
  },
  selectPlan(event) {
    if (!this.data.quoting && !this.data.quoteUncertain)
      this.setData({ plan: event.currentTarget.dataset.plan })
  },
  selectCarrier(event) {
    const index = Number(event.detail.value)
    const carrier = this.data.carrierOptions[index]
    if (!carrier || this.data.quoting || this.data.quoteUncertain) return
    this.setData({
      platformCode: carrier.platformCode,
      selectedCarrierName: carrier.displayName,
      carrierIndex: index,
    })
  },
  amountInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value })
  },
  async requestQuote() {
    if (
      this.data.recoveringOcrDrafts ||
      this.data.quoting ||
      this.data.busy || this.data.uploading || this.data.selectingUploadSource || this._confirmingOrder || this.data.submittingOrder || !this.data.session || this.data.session.orderId ||
      this.data.quoteUncertain ||
      this.data.isMotorcycle ||
      this.data.isManualVehicle
    )
      return
    if (this.data.draftNeedsSave) {
      this.openForm(); this.setData({formError:'请先核对并保存正在编辑的资料。'}); return
    }
    if (!this.data.vehicleReviewed) {
      this.setData({ quoteError: '请先核对车辆资料并点“确认并继续”' })
      return
    }
    const requiredFields = {
      plateNo: '车牌号（未上牌车辆请联系人工）',
      vin: '车架号',
      registerDate: '注册日期',
      issueDate: '行驶证发证日期',
      engineNo: '发动机号',
      brandModel: '品牌型号',
      ownerName: '车主姓名',
      useNature: '使用性质',
      seatCount: '核定座位数',
    }
    if (this.data.mode !== 'demo')
      Object.assign(requiredFields, {
        idNumber: '车主身份证号',
        address: '证件详细地址',
        phone: '联系人手机号',
      })
    const missing = Object.keys(requiredFields).filter(
      (key) => !this.data.vehicle[key],
    )
    if (missing.length) {
      this.setData({
        quoteError:
          '请先修改资料，补充：' +
          missing.map((key) => requiredFields[key]).join('、'),
      })
      return
    }
    let payload
    try {
      const compulsory = this.data.plan === 'COMPULSORY'
      payload = {
        platformCode: this.data.platformCode || 'TAIKANG',
        plan: this.data.plan,
        thirdPartyAmount: compulsory ? '0' : fmt.yuanFromWan(this.data.thirdPartyWan),
        driverAmount: compulsory ? '0' : fmt.yuanFromWan(this.data.driverWan),
        passengerAmount: compulsory ? '0' : fmt.yuanFromWan(this.data.passengerWan),
        medicalAmount: compulsory ? '0' : fmt.yuanFromWan(this.data.medicalWan),
      }
      const revision = this.data.session.vehicleRevision
      if (Number.isSafeInteger(revision) && revision > 0) payload.vehicleRevision = revision
    } catch (error) {
      this.setData({ quoteError: error.message })
      return
    }
    const sid = this.data.session.id
    const markerKey = 'tk.pendingQuote.' + sid, planKey = 'tk.quotePlan.' + sid
    const signature = JSON.stringify(payload)
    if (wx.getStorageSync(markerKey)) {
      this.setData({ quoteUncertain: true })
      await this.refresh()
      return
    }
    if (flow.reusable(this.data.quote, wx.getStorageSync(planKey), signature)) {
      wx.showToast({ title: '已有相同方案的有效报价', icon: 'none' })
      wx.pageScrollTo({ selector: '#quote-result', duration: 250 })
      return
    }
    if (this.data.pendingOcrDraftCount > 0) {
      this.setData({ quoteError: '还有未保存的识别草稿，请先点“恢复识别草稿”并核对保存，再发起新报价。' })
      return
    }
    payload.idempotencyKey = fmt.id('quote')
    const marker = {
      key: payload.idempotencyKey,
      signature,
      createdAt: Date.now(),
    }
    this.setData({ quoting: true, quoteError: '' })
    try {
      wx.setStorageSync(markerKey, marker)
      const result = await api.post(
        '/sessions/' + this.data.session.id + '/quotes',
        payload,
        config.quoteTimeout,
      )
      this._refreshing = null
      if (!result || !result.id || !result.status)
        throw Object.assign(new Error('报价回执无法确认'), { code: 'NETWORK_UNKNOWN' })
      if (flow.settled(result.status)) {
        if (result.status === 'QUOTED') wx.setStorageSync(planKey, { id: result.id, signature })
        wx.removeStorageSync(markerKey)
      } else wx.setStorageSync(markerKey, Object.assign({}, marker, { resultId: result.id }))
      this.setData({
        quote: fmt.quote(result),
        quoteUncertain: !flow.settled(result.status),
        stage: 2,
      })
      if (result.status !== 'QUOTED')
        this.setData({
          quoteError: result.message || '当前资料需要人工核查，请联系人工客服',
        })
      await this.refresh()
      this.schedulePoll()
    } catch (error) {
      this._refreshing = null // Reconciliation must read after the submit attempt.
      if (error.code === 'VEHICLE_REVISION_CHANGED') {
        wx.removeStorageSync(markerKey)
        wx.removeStorageSync('tk.reviewedVehicle.' + sid)
        this._reviewedSession = this._reviewedVehicle = null
        this._staleRevision = payload.vehicleRevision
        this.setData({ stage: 1, vehicleReviewed: false })
        await this.refresh()
        this.setData({ error: '车辆资料已更新，请重新核对后再获取报价。' })
      } else if (error.code === 'OCR_DRAFT_REVIEW_REQUIRED') {
        // A known rejection before submission: do not leave an uncertain quote, or post it again.
        wx.removeStorageSync(markerKey)
        await this.refresh()
        if (!this._disposed && this.data.session?.id === sid) this.setData({
          quoteError: '当前有未核对的识别草稿，请先恢复识别草稿并核对保存，再发起新报价。',
        })
      } else if (['QUOTE_STATE_PENDING', 'QUOTE_ALREADY_AVAILABLE'].includes(error.code)) {
        wx.setStorageSync(markerKey, Object.assign({}, marker, { conflict: error.code, resultId: error.existingQuoteId || '' }))
        this.setData({ quoteUncertain: true, quoteError: '已有报价记录，正在查询结果，不会重复提交。' })
        await this.refresh()
      } else if (
        error.code === 'NETWORK_UNKNOWN' ||
        (error.status >= 500 && error.code !== 'TAIKANG_NOT_CONFIGURED')
      ) {
        this.setData({
          quoteUncertain: true,
          quoteError:
            '报价请求的结果尚未确认。请先刷新查询或联系人工客服，避免重复提交。',
        })
        await this.refresh()
      } else {
        wx.removeStorageSync('tk.pendingQuote.' + this.data.session.id)
        auth.handleError(this, error, 'quoteError')
      }
    } finally {
      this.setData({ quoting: false })
      this.schedulePoll()
    }
  },
  toggleQuoteNumber() {
    const id = this.data.quote?.id
    this.setData({ expandedQuoteId: id && this.data.expandedQuoteId !== id ? id : '' })
  },
  // An explicit user action may check the ledger of THIS quote. Background
  // polling and normal refreshes still use session GET only, never this POST.
  async checkQuoteResult() {
    const { session, quote, quoteUncertain, checkingQuote } = this.data
    if (!session || !quoteUncertain || checkingQuote || this.data.quoting) return
    this.setData({ checkingQuote: true })
    try {
      const pending = wx.getStorageSync('tk.pendingQuote.' + session.id)
      const rows = session.quotes || []
      const original = pending ? flow.matchPending(pending, rows) : rows.find((q) => q.id === quote?.id)
      const matched = !!quote?.id && (original?.id === quote.id || pending?.resultId === quote.id)
      if (matched && ['PROCESSING', 'OUTCOME_UNKNOWN'].includes(quote.status)) {
        try {
          await api.post('/sessions/' + encodeURIComponent(session.id) + '/quotes/' + encodeURIComponent(quote.id) + '/check-result', {})
        } catch (e) {
          if (e.status === 401) { auth.handleError(this, e, 'quoteError'); return }
          // Older servers and inconclusive upstream responses: read the session.
          // Do not remove the marker, use a different ID, or resubmit a quote.
        }
      }
      this._refreshing = null
      await this.refresh()
      if (this.data.quoteUncertain)
        this.setData({ quoteError: '尚无已确认的报价结果，请稍后查询或联系人工客服，无需重新提交。' })
    } finally {
      this.setData({ checkingQuote: false })
    }
  },
  toggleQuoteHistory() {
    this.setData({ showQuoteHistory: !this.data.showQuoteHistory })
  },
  copyQuoteReference(event) {
    const { id, kind } = event.currentTarget.dataset
    const ref = this.data.quote?.reference?.id === id
      ? this.data.quote.reference : this.data.quoteHistoryRefs.find((q) => q.id === id)
    if (!ref || (kind !== 'id' && kind !== 'supplierQuoteRef') || !ref[kind]) return
    wx.setClipboardData({ data: ref[kind] })
  },
  chooseQuote() {
    if (
      !this.data.quote ||
      this.data.quote.status !== 'QUOTED' ||
      this.data.quoting ||
      this.data.quoteUncertain
    )
      return
    if (
      this.data.quote.validUntil &&
      new Date(this.data.quote.validUntil).getTime() <= Date.now()
    ) {
      this.setData({ quoteError: '该报价已过期，请重新报价' })
      return
    }
    wx.setStorageSync(
      'tk.selectedQuote.' + this.data.session.id,
      this.data.quote.id,
    )
    this.setData({ stage: 3 })
    setTimeout(
      () => wx.pageScrollTo({ selector: '#confirmation-card', duration: 250 }),
      100,
    )
  },
  changePlan() {
    wx.removeStorageSync('tk.selectedQuote.' + this.data.session.id)
    this.setData({ stage: 2 })
  },
  async submitOrder() {
    if (this.data.recoveringOcrDrafts || this.data.uploading || this.data.selectingUploadSource || this.data.busy) return
    if (this.data.draftNeedsSave) {
      this.openForm(); this.setData({formError:'请先核对并保存正在编辑的资料。'}); return
    }
    if (
      this._confirmingOrder || this.data.quoting || this.data.submittingOrder || !this.data.session || this.data.session.orderId || this.data.doneOrder ||
      !this.data.quote || this.data.quote.status !== 'QUOTED' || !this.data.vehicle.phone ||
      this.data.quoteUncertain
    )
      return
    const quote = this.data.quote, sessionId = this.data.session.id
    this._confirmingOrder = true
    let confirmed
    try {
      confirmed = await new Promise((resolve) =>
        wx.showModal({
          title: quote.demo ? '确认模拟申请' : '确认提交投保申请',
          content: quote.demo
            ? '本次只创建模拟申请记录，不会向保险公司提交，也不会产生真实保单。'
            : '请确认车辆和保障方案。提交后由客服核对承保资料，此操作不代表已付款或已出单。',
          confirmText: quote.demo ? '继续模拟' : '确认提交',
          confirmColor: '#ff7526',
          success: (result) => resolve(result.confirm),
          fail: () => resolve(false),
        }),
      )
    } finally { this._confirmingOrder = false }
    if (!confirmed || this._disposed || this.data.session.id !== sessionId || this.data.session.orderId || this.data.doneOrder ||
        this.data.quoteUncertain || !this.data.quote || this.data.quote.id !== quote.id || this.data.quote.status !== 'QUOTED') return
    if (quote.validUntil && !(Date.parse(quote.validUntil) > Date.now())) {
      this.setData({ error: '报价已过期，请重新获取报价' })
      return
    }
    const keyName = 'tk.orderKey.' + this.data.quote.id
    const key = wx.getStorageSync(keyName) || fmt.id('order')
    wx.setStorageSync(keyName, key)
    this.setData({ submittingOrder: true, error: '' })
    try {
      const result = await api.post(
        '/sessions/' + this.data.session.id + '/orders',
        { quoteId: this.data.quote.id, idempotencyKey: key, confirmed: true },
      )
      this.setData({ doneOrder: result })
      await this.refresh()
      wx.navigateTo({
        url: '/pages/order-detail/index?id=' + encodeURIComponent(result.id),
      })
    } catch (error) {
      auth.handleError(this, error)
    } finally {
      this.setData({ submittingOrder: false })
    }
  },
  viewOrder() {
    const id =
      this.data.session.orderId ||
      (this.data.doneOrder && this.data.doneOrder.id)
    if (id)
      wx.navigateTo({
        url: '/pages/order-detail/index?id=' + encodeURIComponent(id),
      })
  },
  messageInput(event) {
    this.setData({ messageText: event.detail.value })
  },
  async sendMessage() {
    const content = this.data.messageText.trim()
    if (!this.data.canSend || this._sending) return
    if (!content) {
      wx.showToast({ title: '请先输入问题再发送', icon: 'none' })
      return
    }
    const sessionStatus = this.data.session.status
    const aiAssist =
      ['BOT', 'WAITING'].includes(sessionStatus) && this.data.aiAssistEnabled
    const sendToHuman = sessionStatus === 'BOT' && !this.data.aiAssistEnabled
    this._sending = true
    this.setData({ error: '', aiThinking: aiAssist, busy: sendToHuman })
    const pending =
      this._pendingMessage && this._pendingMessage.content === content
        ? this._pendingMessage
        : { content, clientMessageId: fmt.id('msg') }
    this._pendingMessage = pending
    try {
      if (sendToHuman) {
        const transferred = await api.post(
          '/sessions/' + this.data.session.id + '/handoff',
          { reason: '用户已关闭 AI 辅助，转人工客服继续处理' },
        )
        this.applySession(transferred)
      }
      await api.post(
        '/sessions/' + this.data.session.id + '/messages',
        Object.assign({}, pending, { aiAssist }),
        30000,
      )
      this._pendingMessage = null
      this.setData({ messageText: '' })
      await this.refresh()
      this.schedulePoll()
    } catch (error) {
      auth.handleError(this, error)
    } finally {
      this._sending = false
      this.setData({ aiThinking: false, busy: false })
    }
  },
  async handoff() {
    if (!this.data.session || this.data.busy) return
    this.setData({ busy: true, error: '' })
    try {
      const result = await api.post(
        '/sessions/' + this.data.session.id + '/handoff',
        {
          reason: this.data.isMotorcycle
            ? '摩托车人工办理'
            : '用户请求人工客服协助',
        },
      )
      this.applySession(result)
      await this.refreshMessages()
      this._pollDeadline = Date.now() + 300000
      this.schedulePoll()
      wx.showToast({ title: '已进入人工服务队列', icon: 'none' })
    } catch (error) {
      auth.handleError(this, error)
    } finally {
      this.setData({ busy: false })
    }
  },
  async preview(event) {
    try {
      await media.previewFile(
        event.currentTarget.dataset.id,
        event.currentTarget.dataset.path,
      )
    } catch (error) {
      auth.handleError(this, error)
    }
  },
  requestPrivacyDecision(resolve) {
    if (this._disposed || this._active === false) return resolve({ event: 'disagree' })
    // Each pending platform API owns a resolver; a second request must not replace the first.
    if (!this._privacyResolvers) this._privacyResolvers = new Set()
    this._privacyResolvers.add(resolve)
    if (!this.data.showPrivacy) this.setData({ showPrivacy: true })
  },
  openPrivacyContract() {
    if (!wx.openPrivacyContract)
      return wx.showToast({ title: '当前微信版本无法打开隐私指引', icon: 'none' })
    this._openingPrivacyGuide = true
    wx.openPrivacyContract({
      fail: () => {
        this._openingPrivacyGuide = false
        if (!this._disposed) wx.showToast({ title: '隐私指引暂未打开，请重试', icon: 'none' })
      },
    })
  },
  acceptPrivacy(event) {
    const buttonId = event?.currentTarget?.id
    const pages = getCurrentPages()
    if (buttonId !== 'agree-privacy' || pages[pages.length - 1] !== this ||
        this._disposed || this._active === false || !this.data.showPrivacy) return
    this.finishPrivacyDecision({ buttonId, event: 'agree' })
  },
  rejectPrivacy() {
    this.finishPrivacyDecision({ event: 'disagree' })
  },
  finishPrivacyDecision(answer) {
    const pending = this._privacyResolvers
    if (!pending) return
    this._privacyResolvers = null
    this._openingPrivacyGuide = false
    // Resolve before unmounting the native agree button. No consent is stored locally.
    for (const resolve of pending) {
      try { resolve(answer) } catch (_) { /* A retired native request must not strand the rest. */ }
    }
    if (!this._privacyResolvers && !this._disposed) this.setData({ showPrivacy: false })
  },
  noop() {},
})
