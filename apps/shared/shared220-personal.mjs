import { isShared220, isWorkbenchCustomer } from './shared220-auth.mjs';

export function canUseWorkbenchQuote(user, config) {
  return isWorkbenchCustomer(user) && isShared220(config) && config.miniContract === 'shared220-v1' &&
    config.readOnly === false && config.quoteOnlyAvailable === true && config.workbenchQuoteAvailable === true;
}

export function canUseWorkbenchDocuments(user, config) {
  return canUseWorkbenchQuote(user, config) &&
    config.ocrAvailable === true && config.documentEvidenceAvailable === true;
}

const history = [
  { id: 'myQuotes', label: '我的报价', endpoint: '/workbench/me/quote-records' },
  { id: 'myOrders', label: '我的订单（近90日）', endpoint: '/workbench/me/orders' },
];
export const personalTabs = () => history.map((item) => ({ ...item }));
export const isPersonalTab = (id) => history.some((item) => item.id === id);
export const personalColumns = ['业务编号（尾号）', '版本', '保司 / 渠道', '状态', '业务时间'];

// Never accept a tenant, user, keyword or record id from the caller for self-service.
export function personalReadPath(user, view, page) {
  const item = history.find((entry) => entry.id === view);
  if (!isWorkbenchCustomer(user) || !item) throw new Error('当前身份没有此页面的读取权限。');
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('页码无效。');
  return '/shared220/admin' + item.endpoint + '?page=' + (page - 1) + '&size=20';
}

const text = (value) => typeof value === 'string' ? value.trim() : '';
const invalid = () => new Error('本人业务记录格式不兼容，未展示数据。');

// Keep only the displayed cells in either workspace, never the original response.
export function personalPage(value, page) {
  if (!Number.isSafeInteger(page) || page < 1 || value?.page !== page - 1 ||
      value.size !== 20 || !Number.isSafeInteger(value.totalElements) || value.totalElements < 0 ||
      !Array.isArray(value.items) || value.items.length > 20) throw invalid();
  const items = value.items.map((row) => {
    const id = text(row?.sourceId);
    if (!id || !Number.isSafeInteger(row.revision) || row.revision < 0 ||
        !['QUOTED', 'ISSUED'].includes(row.status) ||
        !/^\d{4}-\d\d-\d\dT/.test(text(row.occurredAt)) || !Number.isFinite(Date.parse(row.occurredAt)))
      throw invalid();
    return [
      '…' + id.slice(-6),
      String(row.revision),
      text(row.insurerName) || text(row.insurerCode) || text(row.serviceCode) || '—',
      row.status === 'ISSUED' ? '已出单' : '报价成功',
      new Date(row.occurredAt).toLocaleString('zh-CN', { hour12: false }),
    ];
  });
  return { items, total: value.totalElements, page, size: 20, partial: false };
}
