const api = require('../../utils/api')
const auth = require('../../utils/auth')
const fmt = require('../../utils/format')
const { validId } = require('../../utils/shared-quote')

const PAGE_SIZE = 20
const canFeature = (user) => (user?.workbenchCustomer === false || user?.workbenchCustomer === undefined) &&
  Array.isArray(user?.enabledFeatures) &&
  user.enabledFeatures.includes('QUOTE_MANAGEMENT')
const hasRole = (user, tenantOnly) => Array.isArray(user?.roleAssignments) &&
  user.roleAssignments.some((assignment) =>
    ['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE'].includes(assignment?.roleCode) &&
    (assignment.scope === 'TENANT' || (!tenantOnly && assignment.scope === 'ORGANIZATION' &&
      validId(assignment.organizationUnitId))))
const hasQuoteRead = (user) => user?.principalType === 'TENANT_USER' && canFeature(user) && hasRole(user, false)
const hasOrderRead = (user) => user?.principalType === 'TENANT_USER' && canFeature(user) && hasRole(user, true)
const endpoints = {
  quotes: '/shared220/admin/quotes',
  orders: '/shared220/admin/tenant/order-query/records',
  myQuotes: '/shared220/admin/workbench/me/quote-records',
  myOrders: '/shared220/admin/workbench/me/orders',
}
const text = (value) => typeof value === 'string' && value.trim() ? value.trim() : ''
const tail = (value) => {
  const valueText = text(value)
  return valueText ? '…' + valueText.slice(-6) : '—'
}
const date = (value) => fmt.formatTime(value) || '时间未提供'
const provider = (value) => ({
  TK: '泰康车险', TAIKANG: '泰康车险', MC_TAIKANG: '泰康摩托',
  MC_DADI: '大地摩托', MC_SUNSHINE: '阳光摩托', XINBAO_API: '鑫宝车险',
})[text(value)] || (text(value) || '未知渠道')
const status = (value) => ({
  SUCCEEDED: '报价成功', QUOTE_READY: '报价成功', QUOTED: '报价成功',
  PROCESSING: '报价处理中', QUOTE_REQUESTED: '报价处理中', RPA_RUNNING: '报价处理中',
  NOT_STARTED: '待处理', PENDING: '待处理', UNKNOWN: '结果待核实', OUTCOME_UNKNOWN: '结果待核实',
  FAILED: '报价失败', FLOW_FAILED: '报价失败', CANCELLED: '已取消', SUPERSEDED: '已失效',
  COMPLETED: '已完成', RUNNING: '处理中',
})[text(value)] || (text(value) || '状态待核对')

function pageResult(raw, page) {
  if (!raw || !Array.isArray(raw.items) || raw.page !== page - 1 || raw.size !== PAGE_SIZE ||
      !Number.isSafeInteger(raw.totalElements) || raw.totalElements < 0 ||
      (raw.sourceWarnings != null && !Array.isArray(raw.sourceWarnings))) throw api.invalidResponse()
  return { items: raw.items, total: raw.totalElements, partial: !!raw.sourceWarnings?.length }
}

function quoteRows(raw) {
  return raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !validId(item.quoteDraftId))
      throw api.invalidResponse()
    const truth = item.businessTruth && typeof item.businessTruth === 'object' ? item.businessTruth : {}
    return {
      id: item.quoteDraftId,
      number: tail(item.quoteDraftId),
      channel: provider(item.providerCode),
      state: status(text(truth.quoteStatus) || text(item.status)),
      time: date(item.quoteRequestedAt),
    }
  })
}

function orderRows(raw) {
  return raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw api.invalidResponse()
    const id = text(item.originalBusinessId) || text(item.recordId)
    if (!id) throw api.invalidResponse()
    const platform = text(item.platformName) || (text(item.platformCode) && provider(item.platformCode))
    const channel = [platform, text(item.insurerName)]
      .filter(Boolean).join(' / ') || '摩托单据'
    return {
      id,
      number: tail(id),
      channel,
      state: status(text(item.businessStage) || text(item.statusGroup)),
      time: date(item.requestedAt),
    }
  })
}

function personalRows(items, page) {
  return items.map((item, index) => {
    if (!validId(item?.sourceId) || !Number.isSafeInteger(item.revision) || item.revision < 0 ||
        !['QUOTED', 'ISSUED'].includes(item.status) ||
        !/^\d{4}-\d\d-\d\dT/.test(text(item.occurredAt)) || !Number.isFinite(Date.parse(item.occurredAt)))
      throw api.invalidResponse()
    return {
      id: page + '-' + index,
      number: tail(item.sourceId),
      channel: text(item.insurerName) || provider(item.insurerCode || item.serviceCode),
      state: item.status === 'ISSUED' ? '已出单' : '报价成功',
      time: date(item.occurredAt),
    }
  })
}

const emptyList = () => ({ items: [], page: 1, total: 0, hasMore: false, partial: false })
const emptyPage = () => ({
  ...emptyList(), loading: false, error: '', retryable: false, loggedIn: false,
  userName: '', tabs: [], activeTab: '', personal: false,
})

Page({
  data: emptyPage(),
  onLoad() {
    this._active = true
    this._owner = api.token()
    if (!this._owner || !api.isShared()) {
      this.retire()
      auth.ensureLogin()
      return
    }
    this._off = api.onAuthChange(() => this.retire())
    return this.loadIdentity()
  },
  onShow() {
    if (!this._active) return
    if (this._owner !== api.token() || !api.isShared()) return this.retire()
    if (!this._hidden) return
    this._hidden = false
    return this.loadIdentity()
  },
  onHide() {
    if (!this._active) return
    this._hidden = true
    this._request = null
    this.setData(emptyPage())
  },
  onUnload() { this.detach() },
  detach() {
    this._active = false
    this._owner = ''
    this._request = null
    this._off?.()
    this._off = null
  },
  retire() {
    this.detach()
    this.setData({ ...emptyPage(), error: '登录状态已变化，请返回首页重新登录' })
  },
  current() {
    if (!this._active || this._hidden) return false
    if (this._owner === api.token() && api.isShared()) return true
    this.retire()
    return false
  },
  // A tab can be selected again before its first response arrives.
  async read(path, apply) {
    const request = {}
    this._request = request
    this.setData({ loading: true, error: '', retryable: false })
    try {
      const result = await api.get(path)
      if (request === this._request && this.current()) return apply(result)
    } catch (error) {
      if (request !== this._request || !this.current()) return
      if (error.status === 401 || error.code === 'AUTH_CHANGED') return this.retire()
      if (error.status === 403) {
        this.setData({ ...emptyPage(), error: '当前账号无权查看这些记录，请重新核对权限', retryable: true })
      } else {
        this.setData({ error: api.homeError(error), retryable: true })
      }
    } finally {
      if (request === this._request && this.current()) {
        this._request = null
        this.setData({ loading: false })
      }
    }
  },
  loadIdentity() {
    if (!this.current()) return
    this.setData(emptyPage())
    return this.read('/auth/me', (user) => {
      if (!api.sharedPrincipal(user)) throw api.invalidResponse()
      const personal = user.workbenchCustomer === true
      const tabs = personal ? [
        { id: 'myQuotes', label: '我的报价' },
        { id: 'myOrders', label: '我的订单（近90日）' },
      ] : [
        ...(hasQuoteRead(user) ? [{ id: 'quotes', label: '报价记录' }] : []),
        ...(hasOrderRead(user) ? [{ id: 'orders', label: '摩托单据' }] : []),
      ]
      const activeTab = tabs.some((tab) => tab.id === this._preferredTab) ? this._preferredTab : tabs[0]?.id || ''
      getApp().globalData.user = user
      this.setData({ loggedIn: true, userName: user.displayName || user.username || '用户', tabs, activeTab, personal })
      if (activeTab) return this.load(true)
    })
  },
  selectTab(event) {
    const id = event.currentTarget.dataset.id
    if (!this.current() || !this.data.tabs.some((tab) => tab.id === id) || id === this.data.activeTab) return
    this._preferredTab = id
    this.setData({ activeTab: id })
    return this.load(true)
  },
  load(reset = true) {
    if (!this.current() || !this.data.activeTab || (!reset && this.data.loading)) return
    const active = this.data.activeTab
    const page = reset ? 1 : this.data.page + 1
    if (reset) this.setData(emptyList())
    if (!Object.hasOwn(endpoints, active) || !this.data.tabs.some(tab => tab.id === active)) return
    const path = endpoints[active] + '?page=' + (page - 1) + '&size=' + PAGE_SIZE
    return this.read(path, (raw) => {
      const result = pageResult(raw, page)
      const incoming = this.data.personal ? personalRows(result.items, page)
        : active === 'quotes' ? quoteRows(result.items) : orderRows(result.items)
      const items = reset ? incoming : this.data.items.concat(incoming)
      const partial = this.data.partial || result.partial
      this.setData({ items, page, total: result.total, hasMore: items.length < result.total, partial })
    })
  },
  refresh() { return this.loadIdentity() },
  more() { if (this.data.hasMore) return this.load(false) },
  back() { wx.switchTab({ url: '/pages/home/index' }) },
})

module.exports = { hasQuoteRead, hasOrderRead, pageResult, quoteRows, orderRows, personalRows }
