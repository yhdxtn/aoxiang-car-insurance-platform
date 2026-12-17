import { hasSharedCapability, isSharedPrincipal, isWorkbenchCustomer } from '../../shared/shared220-auth.mjs';
import { canUseWorkbenchQuote, personalColumns, personalReadPath, personalTabs, isPersonalTab } from '../../shared/shared220-personal.mjs';
export {
  hasSharedCapability, isSharedPrincipal, isShared220, isWorkbenchCustomer, sharedName, sharedRole, sharedLoginBody,
  validateSharedLogin, sameBackend, restoreVerifiedSession,
} from '../../shared/shared220-auth.mjs';
export function canUseSharedTaikangQuote(user, quoteOnlyAvailable) {
  return Boolean(quoteOnlyAvailable && user?.principalType === 'TENANT_USER' &&
    user.enabledFeatures?.includes('QUOTE_MANAGEMENT') &&
    hasSharedCapability(user, 'ADMIN_QUOTE_VIEW') && hasSharedCapability(user, 'ADMIN_QUOTE_OPERATE'));
}
export function canUseSharedOcr(user, ocrAvailable) {
  return Boolean(ocrAvailable && user?.principalType === 'TENANT_USER' &&
    user.enabledFeatures?.includes('QUOTE_MANAGEMENT') &&
    (hasSharedCapability(user, 'ADMIN_QUOTE_VIEW') || hasSharedCapability(user, 'ADMIN_QUOTE_OPERATE')));
}
const tenantItems = [
  {
    id: 'quote',
    label: '常规报价记录',
    icon: 'chat',
    feature: 'QUOTE_MANAGEMENT',
    caps: ['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE'],
    endpoint: '/quotes',
    filter: 'mobile',
    filterLabel: '联系电话',
  },
  {
    id: 'taikang-records',
    label: '泰康报价记录',
    icon: 'car',
    feature: 'QUOTE_MANAGEMENT',
    caps: ['ADMIN_QUOTE_VIEW'],
    endpoint: '/tenant/taikang/staged',
    filter: 'mobile',
    filterLabel: '联系电话',
  },
  {
    id: 'motorcycle-records',
    label: '摩托报价记录',
    icon: 'car',
    feature: 'QUOTE_MANAGEMENT',
    caps: ['ADMIN_QUOTE_VIEW'],
    endpoint: '/tenant/motorcycle/quotes',
    filter: 'mobile',
    filterLabel: '联系电话',
  },
  {
    id: 'orders',
    label: '业务单据',
    icon: 'orders',
    feature: 'QUOTE_MANAGEMENT',
    caps: ['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE'],
    tenantOnly: true,
    endpoint: '/tenant/order-query/records',
    filter: 'keyword',
    filterLabel: '业务编号 / 客户关键词',
  },
  {
    id: 'customers',
    label: '客户资料',
    icon: 'users',
    feature: 'CUSTOMER_MANAGEMENT',
    caps: ['ADMIN_CUSTOMER_VIEW'],
    endpoint: '/customers',
    filter: 'mobile',
    filterLabel: '联系电话',
  },
  {
    id: 'vehicles',
    label: '车辆资料',
    icon: 'car',
    feature: 'VEHICLE_MANAGEMENT',
    caps: ['ADMIN_VEHICLE_VIEW'],
    endpoint: '/vehicles',
    filter: 'plateNumber',
    filterLabel: '车牌号',
  },
  {
    id: 'organizations',
    label: '组织架构',
    icon: 'tree',
    feature: 'ORGANIZATION_MANAGEMENT',
    caps: ['ADMIN_ORGANIZATION_MANAGE'],
    endpoint: '/tenant/organizations',
    array: true,
  },
  {
    id: 'users',
    label: '人员与权限',
    icon: 'shield',
    feature: 'USER_MANAGEMENT',
    caps: ['ADMIN_USER_MANAGE'],
    endpoint: '/tenant/users',
    array: true,
  },
];
export function sharedMenuForConfig(user, config) {
  const items = sharedMenu(user, config?.quoteOnlyAvailable === true, config?.ocrAvailable === true,
    config?.assistantAvailable === true);
  if (canUseWorkbenchQuote(user, config))
    items.splice(1, 0, { id: 'taikang-quote', label: '泰康普通车报价', icon: 'car', group: '我的业务', quoteOnly: true });
  return items;
}
export function sharedMenu(user, quoteOnlyAvailable = false, ocrAvailable = false, assistantAvailable = false) {
  if (!isSharedPrincipal(user)) return [];
  if (isWorkbenchCustomer(user)) return [
    { id: 'dashboard', label: '个人工作台', icon: 'grid', group: '总览' },
    ...personalTabs().map((item) => ({
      ...item, icon: item.id === 'myQuotes' ? 'car' : 'orders', group: '我的业务',
    })),
  ];
  const home = { id: 'dashboard', label: '共享工作台', icon: 'grid', group: '总览' };
  if (user.principalType === 'PLATFORM_OPERATOR') {
    const platformItems = [
      home,
      {
        id: 'orders',
        label: '业务单据',
        icon: 'orders',
        group: '共享业务',
        endpoint: '/platform/orders',
        filter: 'keyword',
        filterLabel: '业务编号 / 来源关键词',
      },
    ];
    if (hasSharedCapability(user, 'PLATFORM_CONFIGURATION_VIEW'))
      platformItems.push(
        {
          id: 'shared-config',
          label: '共享配置状态',
          icon: 'sliders',
          group: '系统配置',
          endpoint: '/platform/configuration',
          array: true,
        },
        {
          id: 'shared-accounts',
          label: '报价账号状态',
          icon: 'shield',
          group: '系统配置',
          endpoint: '/platform/quote-accounts',
          filter: 'providerCode',
          filterLabel: '平台代码，如 TK / XINBAO_API',
        },
      );
    return platformItems;
  }
  const tenantMenu = [
    home,
    ...tenantItems
      .filter(
        (item) =>
          user.enabledFeatures?.includes(item.feature) &&
          item.caps.some((cap) => hasSharedCapability(user, cap, item.tenantOnly)),
      )
      .map((item) => ({
        ...item,
        group: ['organizations', 'users'].includes(item.id) ? '组织与权限' : '共享业务',
      })),
  ];
  const canQuote = canUseSharedTaikangQuote(user, quoteOnlyAvailable);
  const canOcr = canUseSharedOcr(user, ocrAvailable);
  if (canQuote || canOcr || canUseSharedOcr(user, assistantAvailable))
    tenantMenu.push({
      id: 'taikang-quote',
      label: canQuote ? '泰康报价工作台' : canOcr ? '证件识别' : 'AI辅助建议',
      icon: 'chat',
      group: '共享业务',
      quoteOnly: canQuote,
    });
  return tenantMenu;
}
export function sharedListPath(user, pageId, page = 1, search = '') {
  if (isWorkbenchCustomer(user)) return personalReadPath(user, pageId, page);
  const item = sharedMenu(user).find((entry) => entry.id === pageId);
  if (!item?.endpoint) throw new Error('当前身份没有此页面的读取权限。');
  if (!Number.isInteger(page) || page < 1) throw new Error('页码无效。');
  const path = '/shared220/admin' + item.endpoint;
  if (item.array) return path;
  const q = new URLSearchParams({ page: String(page - 1), size: '20' });
  if (item.filter && search.trim()) q.set(item.filter, search.trim());
  return `${path}?${q}`;
}
export function sharedPage(value, array = false, page = 1) {
  if (array) {
    if (!Array.isArray(value)) throw new Error('上游列表格式不兼容，未展示数据。');
    return {
      items: value.slice((page - 1) * 20, page * 20),
      total: value.length,
      page,
      size: 20,
      partial: false,
    };
  }
  if (
    !value ||
    !Array.isArray(value.items) ||
    !Number.isInteger(value.page) ||
    value.page < 0 ||
    !Number.isInteger(value.size) ||
    value.size < 1 ||
    !Number.isSafeInteger(value.totalElements) ||
    value.totalElements < 0
  )
    throw new Error('上游分页格式不兼容，未展示数据。');
  return {
    items: value.items,
    total: value.totalElements,
    page: value.page + 1,
    size: value.size,
    partial: Array.isArray(value.sourceWarnings) && value.sourceWarnings.length > 0,
  };
}
export function sharedMoney(value, currency = 'CNY') {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^\d+(\.\d+)?$/.test(String(value)) ||
    !Number.isFinite(Number(value)) ||
    Number(value) > Number.MAX_SAFE_INTEGER
  )
    return '未提供';
  if (currency !== 'CNY')
    return `${String(value)} ${/^[A-Z]{3}$/.test(currency) ? currency : '币种待核实'}`;
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(
    Number(value),
  );
}
export function sharedDate(value) {
  if (!value || Number.isNaN(Date.parse(value))) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}
export const sharedText = (value) =>
  (typeof value === 'string' || typeof value === 'number') && String(value).trim()
    ? String(value)
    : '—';
const shown = (row, key, fallback) => row.displayFields?.[key] ?? fallback;
const field = (row, key) => row.fullFields?.[key] ?? row.maskedFields?.[key];
export const sharedStatus = (value) =>
  ({
    ACTIVE: '启用',
    DISABLED: '停用',
    SUSPENDED: '暂停',
    PENDING: '待处理',
    RUNNING: '处理中',
    COMPLETED: '已完成',
    FAILED: '失败',
    HISTORICAL: '历史记录',
    SUCCEEDED: '成功',
    UNKNOWN: '结果待核实',
    NOT_STARTED: '尚未开始',
    WAITING_FOR_REVIEW: '待人工核对',
    COLLECTING: '等待资料',
    NEEDS_DATA: '待补充资料',
    REJECTED: '未通过',
    COMPLETE: '已交付',
  })[value] || sharedText(value);
export function sharedColumns(page, user) {
  if (isWorkbenchCustomer(user)) return isPersonalTab(page) ? personalColumns : [];
  if (page === 'orders' && user.principalType === 'PLATFORM_OPERATOR')
    return ['业务编号', '租户', '渠道', '业务阶段', '来源群', '发起人', '请求时间'];
  return (
    {
      orders: ['业务编号', '渠道 / 保司', '客户', '组织', '业务阶段', '请求时间'],
      quote: ['报价编号', '客户', '所属组织', '执行渠道', '报价状态', '请求时间'],
      'taikang-records': ['原单编号', '客户', '车辆', '阶段', '保司返回总保费', '创建时间'],
      'motorcycle-records': ['业务编号', '客户', '渠道', '组织', '报价状态', '创建时间'],
      customers: ['客户', '电话', '状态', '资料版本', '车辆数', '更新时间'],
      vehicles: ['车牌', '客户', '车辆识别码', '状态', '资料版本', '更新时间'],
      organizations: ['组织名称', '组织代码', '组织类型', '上级组织 ID', '状态'],
      users: ['账号', '姓名', '所属组织 ID', '状态', '角色分配数'],
      'shared-config': ['配置项目', '分类', '配置状态', '校验状态', '配置来源', '版本'],
      'shared-accounts': ['账号名称', '执行平台', '租户', '账号状态', '已保存登录状态', '配置状态'],
    }[page] || []
  );
}
export function sharedCells(page, user, r) {
  if (isWorkbenchCustomer(user)) return isPersonalTab(page) && Array.isArray(r) ? r : [];
  if (page === 'orders' && user.principalType === 'PLATFORM_OPERATOR')
    return [
      r.businessId,
      r.tenantName,
      r.platformCode,
      sharedStatus(r.businessStage),
      r.sourceGroupName,
      r.sourceMemberName,
      sharedDate(r.requestedAt),
    ].map(sharedText);
  const data = {
    orders: [
      r.originalBusinessId,
      [r.platformName, r.insurerName].filter(Boolean).join(' / '),
      r.customerName || r.maskedCustomerName,
      r.organizationName,
      sharedStatus(r.businessStage),
      sharedDate(r.requestedAt),
    ],
    quote: [
      r.quoteDraftId,
      shown(r, 'NAME', r.maskedCustomerName),
      r.organizationName,
      r.providerCode,
      sharedStatus(r.businessTruth?.quoteStatus || r.status),
      sharedDate(r.quoteRequestedAt),
    ],
    'taikang-records': [
      r.quotationRef || r.id,
      field(r, 'NAME'),
      field(r, 'PLATE_NUMBER'),
      r.phaseLabel || sharedStatus(r.phase),
      sharedMoney(r.totalPremium),
      sharedDate(r.createdAt),
    ],
    'motorcycle-records': [
      r.id,
      field(r, 'NAME'),
      r.providerCode,
      r.organizationName,
      sharedStatus(r.quoteStatus || r.status),
      sharedDate(r.createdAt),
    ],
    customers: [
      shown(r, 'name', r.maskedName),
      shown(r, 'mobile', r.maskedMobile),
      sharedStatus(r.status),
      r.version,
      r.vehicleCount,
      sharedDate(r.updatedAt),
    ],
    vehicles: [
      shown(r, 'plateNumber', r.maskedPlateNumber),
      shown(r, 'customerName', r.maskedCustomerName),
      shown(r, 'vin', r.maskedVin),
      sharedStatus(r.status),
      r.version,
      sharedDate(r.updatedAt),
    ],
    organizations: [
      r.name,
      r.code,
      { HEAD_OFFICE: '总部', BRANCH: '分支机构', DEPARTMENT: '部门', TEAM: '团队' }[r.type] ||
        r.type,
      r.parentId,
      sharedStatus(r.status),
    ],
    users: [
      r.username,
      r.displayName,
      r.primaryOrganizationId,
      sharedStatus(r.status),
      Array.isArray(r.roleAssignments) ? r.roleAssignments.length : null,
    ],
    'shared-config': [
      r.displayName,
      r.category,
      r.configured === true ? '已配置' : r.configured === false ? '未配置' : '未知',
      r.valid === true ? '有效' : r.valid === false ? '需检查' : '未知',
      r.source,
      r.version,
    ],
    'shared-accounts': [
      r.accountCode,
      r.providerCode,
      r.tenantName,
      sharedStatus(r.status),
      sharedStatus(r.loginStatus),
      sharedStatus(r.configurationState),
    ],
  };
  return (data[page] || []).map(sharedText);
}
export function sharedDetailPath(user, pageId, row) {
  const entry = sharedMenu(user).find((item) => item.id === pageId);
  if (!entry?.endpoint) throw new Error('当前身份没有此页面的读取权限。');
  if (isWorkbenchCustomer(user)) return null;
  const encode = (value) => {
    if (typeof value !== 'string' || !value || value.length > 200)
      throw new Error('上游业务标识缺失。');
    return encodeURIComponent(value);
  };
  if (pageId === 'orders')
    return user.principalType === 'PLATFORM_OPERATOR'
      ? `/shared220/admin/platform/orders/${encode(row.tenantId)}/${encode(row.platformCode)}/${encode(row.businessId)}`
      : null;
  if (pageId === 'organizations' || pageId === 'shared-config') return null;
  if (pageId === 'shared-accounts')
    return '/shared220/admin/platform/quote-account-credentials/' + encode(row.id);
  const id =
    pageId === 'quote'
      ? row.quoteDraftId
      : pageId === 'customers'
        ? row.customerId
        : pageId === 'vehicles'
          ? row.vehicleId
          : row.id;
  return '/shared220/admin' + entry.endpoint + '/' + encode(id);
}
export function sharedDetailFields(page, user, row, detail) {
  if (isWorkbenchCustomer(user)) return [];
  if (page === 'shared-accounts')
    return [
      { label: '账号名称', value: sharedText(row.accountCode) },
      { label: '执行平台', value: sharedText(row.providerCode) },
      { label: '接入方式', value: sharedText(detail?.accessMode) },
      {
        label: '密钥状态',
        value:
          detail?.secretConfigured === true
            ? '已配置（不回显）'
            : detail?.secretConfigured === false
              ? '未配置'
              : '未知',
      },
      { label: '配置状态', value: sharedStatus(detail?.configurationState) },
      { label: '凭据版本', value: sharedText(detail?.credentialVersion) },
      { label: '已应用版本', value: sharedText(detail?.appliedVersion) },
      { label: '更新时间', value: sharedDate(detail?.updatedAt) },
    ];
  const profile =
    detail?.quote ||
    detail?.summary ||
    detail?.profile ||
    (page === 'users' ? detail : null) ||
    row;
  const result = sharedColumns(page, user).map((label, i) => ({
    label,
    value: sharedCells(page, user, profile)[i],
  }));
  // Deliberately project known display fields. Never dump upstream JSON or render
  // arbitrary keys, supplier payloads, credentials, signed links or documents.
  if (page === 'orders' && user.principalType === 'PLATFORM_OPERATOR' && detail?.fields) {
    for (const [key, label] of [
      ['NAME', '客户'],
      ['MOBILE', '电话'],
      ['PLATE_NUMBER', '车牌'],
      ['VEHICLE_NAME', '车型'],
    ]) {
      if (detail.fields[key]) result.push({ label, value: sharedText(detail.fields[key]) });
    }
  }
  if (page === 'users' && Array.isArray(profile.roleAssignments)) {
    for (const assignment of profile.roleAssignments) {
      result.push({
        label: assignment.role?.name || '角色范围',
        value: `${assignment.scope === 'TENANT' ? '租户' : '组织'}${assignment.scope === 'ORGANIZATION' ? ' · ' + sharedText(assignment.organizationId) : ''}${assignment.includeDescendants ? ' · 含下级组织' : ''}`,
      });
    }
  }
  return result;
}
export function sharedOffers(page, detail) {
  const offers =
    page === 'quote'
      ? detail?.offers
      : page === 'motorcycle-records'
        ? detail?.summary?.offers
        : null;
  if (!Array.isArray(offers)) return [];
  return offers.map((offer) => ({
    id: offer.id,
    name:
      page === 'quote'
        ? sharedText(offer.insurerName || offer.insurerCode)
        : sharedText(offer.bussNo),
    amount: sharedMoney(
      page === 'quote' ? offer.totalPremium : offer.sumPre,
      offer.currency || 'CNY',
    ),
    status: page === 'quote' ? sharedStatus(offer.status) : '原单回包金额',
  }));
}
