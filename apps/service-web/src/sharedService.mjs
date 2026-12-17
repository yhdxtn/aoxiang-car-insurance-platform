import { hasSharedCapability, isSharedPrincipal, isWorkbenchCustomer } from '../../shared/shared220-auth.mjs';
import { canUseWorkbenchQuote, isPersonalTab, personalColumns, personalPage, personalReadPath, personalTabs } from '../../shared/shared220-personal.mjs';

// The management workspace authenticates independently. Never pass session or user data in a link.
export function workbenchQuoteLink(user, config, adminUrl) {
  if (!canUseWorkbenchQuote(user, config)) return '';
  try {
    const url = new URL(adminUrl);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search ||
        (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return '';
    url.hash = 'taikang-quote';
    return url.href;
  } catch { return ''; }
}

const routes = {
  quotes: '/quotes',
  orders: '/tenant/order-query/records',
  conversations: '/tenant/wecom/conversations',
};
const allowedFeature = (user, key) =>
  Array.isArray(user?.enabledFeatures) && user.enabledFeatures.includes(key);

export function canEnterSharedService(user) {
  return isSharedPrincipal(user) &&
    (user.principalType === 'PLATFORM_OPERATOR' || serviceTabs(user).length > 0);
}

export function serviceTabs(user) {
  if (isWorkbenchCustomer(user)) return personalTabs().map(({ id, label }) => ({ id, label }));
  if (user?.principalType !== 'TENANT_USER') return [];
  const canQuote = (tenantOnly) => allowedFeature(user, 'QUOTE_MANAGEMENT') &&
    ['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE'].some((code) => hasSharedCapability(user, code, tenantOnly));
  return [
    ...(canQuote(false) ? [{ id: 'quotes', label: '报价记录' }] : []),
    ...(canQuote(true) ? [{ id: 'orders', label: '业务单据' }] : []),
    ...(allowedFeature(user, 'WECOM_BUSINESS') && hasSharedCapability(user, 'ADMIN_ACCESS_MANAGE', true)
      ? [{ id: 'conversations', label: '企微会话' }]
      : []),
  ];
}

export function serviceReadPath(user, view, page = 1, keyword = '') {
  if (isWorkbenchCustomer(user)) return personalReadPath(user, view, page);
  if (!serviceTabs(user).some(({ id }) => id === view)) throw new Error('当前账号未获此项查询权限。');
  if (view === 'conversations') return '/shared220/admin' + routes[view];
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('页码无效。');
  const query = new URLSearchParams({ page: String(page - 1), size: '20' });
  if (view === 'orders' && keyword.trim()) query.set('keyword', keyword.trim());
  return '/shared220/admin' + routes[view] + '?' + query;
}

const stateLabels = new Map(Object.entries({
  ACTIVE: '启用', ENABLED: '启用', DISABLED: '停用', SUSPENDED: '暂停',
  QUOTED: '报价成功', SUCCEEDED: '成功', FAILED: '失败', UNKNOWN: '结果待核实',
  OUTCOME_UNKNOWN: '结果待核实', PENDING: '待处理', RUNNING: '处理中',
  COMPLETED: '已完成', CANCELLED: '已取消',
}));
const shown = (v) => (typeof v === 'string' && v.trim()) || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : '—';
const stage = (v) => stateLabels.get(v) || shown(v);
const date = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v))
  ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';
const channel = (r) => [r.platformName || r.platformCode, r.insurerName].filter(Boolean).join(' / ');
const rowFields = {
  quotes: {
    cols: ['报价编号', '客户', '所属组织', '渠道', '报价状态', '请求时间'],
    values: (r) => [r.quoteDraftId, r.maskedCustomerName, r.organizationName, r.providerCode,
      stage(r.businessTruth?.quoteStatus ?? r.status), date(r.quoteRequestedAt)],
  },
  orders: {
    cols: ['原业务编号', '渠道 / 保司', '客户', '所属组织', '业务状态', '请求时间'],
    values: (r) => [r.originalBusinessId || r.recordId, channel(r), r.maskedCustomerName,
      r.organizationName, stage(r.businessStage), date(r.requestedAt)],
  },
  conversations: {
    cols: ['会话名称', '原会话编号', '所属组织编号', '成员数', '会话状态', '报价权限'],
    values: (r) => [r.displayName, r.businessConversationId, r.organizationUnitId, r.participantCount,
      stage(r.status), r.quoteEnabled === true ? '已开启' : r.quoteEnabled === false ? '未开启' : '—'],
  },
};

export function servicePage(view, payload, requestedPage) {
  if (isPersonalTab(view)) {
    const { items, total, partial } = personalPage(payload, requestedPage);
    return { cols: personalColumns, rows: items, total, partial };
  }
  if (!Object.hasOwn(rowFields, view)) throw new Error('查询类型无效。');
  const array = view === 'conversations';
  const items = array ? payload : payload?.items;
  if (!Array.isArray(items) || items.some((r) => !r || typeof r !== 'object' || Array.isArray(r)) ||
      (!array && (payload.page !== requestedPage - 1 || payload.size !== 20 ||
        !Number.isSafeInteger(payload.totalElements) || payload.totalElements < 0)))
    throw new Error('220 返回的数据格式不兼容。');
  const { cols, values } = rowFields[view];
  const rows = (array ? items.slice((requestedPage - 1) * 20, requestedPage * 20) : items).map((r) => values(r).map(shown));
  return {
    cols, rows,
    total: array ? items.length : payload.totalElements,
    partial: !array && Array.isArray(payload.sourceWarnings) && payload.sourceWarnings.length > 0,
  };
}
