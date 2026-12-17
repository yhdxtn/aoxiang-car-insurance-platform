export const roles = {
  ADMIN: '总部管理员',
  FINANCE: '总部财务',
  AGENT: '代理',
  CUSTOMER: '普通用户',
  SERVICE: '人工客服',
};
export const vehicleTypes = { CAR: '家用车', TRUCK: '货车', MOTORCYCLE: '摩托车' };
export const statuses = {
  PENDING_REVIEW: '待审核',
  PROCESSING: '处理中',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  BOT: '智能接待',
  WAITING: '等待人工',
  SERVING: '人工接待',
  ACTIVE: '人工接待',
  CLOSED: '已结束',
  QUOTED: '报价成功',
  MANUAL_REQUIRED: '需人工核验',
  FAILED: '报价失败',
  OUTCOME_UNKNOWN: '结果待核实',
  INVALIDATED: '已失效',
  EXPIRED: '已过期',
  SUPERSEDED: '已失效',
  ONLINE: '已登录',
  ERROR: '检查失败',
  VERIFICATION_REQUIRED: '需要人工验证',
  DEMO: '未连接',
  NOT_CHECKED: '尚未检查',
  READY: '待检查',
  PLANNED: '待接入',
  DISABLED: '已关闭',
  DEPRECATED: '已弃用',
  IMPLEMENTED: '已有适配器',
  AVAILABLE: '已有适配器',
  MANUAL_ONLY: '仅人工处理',
  NEEDS_ADAPTER: '待开发适配器',
};
export const menu = [
  {
    id: 'dashboard',
    group: '总览',
    label: '工作台',
    icon: 'grid',
    roles: ['ADMIN', 'FINANCE', 'AGENT'],
  },
  { id: 'quote', group: '业务运营', label: '报价工作台', icon: 'chat', roles: ['ADMIN', 'AGENT'] },
  {
    id: 'orders',
    group: '业务运营',
    label: '订单管理',
    icon: 'orders',
    roles: ['ADMIN', 'FINANCE', 'AGENT'],
  },
  {
    id: 'customers',
    group: '业务运营',
    label: '客户管理',
    icon: 'users',
    roles: ['ADMIN', 'AGENT'],
  },
  {
    id: 'organizations',
    group: '组织与经营',
    label: '组织架构',
    icon: 'tree',
    roles: ['ADMIN', 'AGENT'],
  },
  {
    id: 'users',
    group: '组织与经营',
    label: '人员与权限',
    icon: 'shield',
    roles: ['ADMIN', 'AGENT'],
  },
  {
    id: 'policies',
    group: '组织与经营',
    label: '政策管理',
    icon: 'file',
    roles: ['ADMIN', 'FINANCE', 'AGENT'],
  },
  {
    id: 'finance',
    group: '组织与经营',
    label: '业绩与佣金',
    icon: 'chart',
    roles: ['ADMIN', 'FINANCE', 'AGENT'],
  },
  {
    id: 'points',
    group: '组织与经营',
    label: '积分管理',
    icon: 'gift',
    roles: ['ADMIN', 'FINANCE', 'AGENT'],
  },
  { id: 'taikang', group: '报价渠道', label: '泰康报价配置', icon: 'sliders', roles: ['ADMIN'] },
  { id: 'integrations', group: '报价渠道', label: 'AI 与 OCR 配置', icon: 'shield', roles: ['ADMIN'] },
  { id: 'carriers', group: '报价渠道', label: '报价平台目录', icon: 'shield', roles: ['ADMIN'] },
  { id: 'audit', group: '系统管理', label: '操作日志', icon: 'clock', roles: ['ADMIN'] },
  {
    id: 'account',
    group: '系统管理',
    label: '账号安全',
    icon: 'lock',
    roles: ['ADMIN', 'FINANCE', 'AGENT'],
  },
];
export const money = (value) => {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number)
    ? number.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—';
};
export const date = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('zh-CN', { hour12: false });
};
export const roleName = (value) => roles[value] || value || '—';
export const userRoleName = (user) => {
  if (!user) return '—';
  if (user.role === 'AGENT') return Number(user.agentLevel) === 2 ? '二级代理' : '一级代理';
  return roleName(user.role);
};
export const statusName = (value) => statuses[value] || value || '—';
export function statusTone(status) {
  if (['COMPLETED', 'QUOTED', 'ONLINE', 'SUCCEEDED'].includes(status)) return 'green';
  if (['FAILED', 'CANCELLED', 'ERROR', 'OUTCOME_UNKNOWN'].includes(status)) return 'red';
  if (['PROCESSING', 'ACTIVE', 'SERVING', 'BOT'].includes(status)) return 'blue';
  return 'amber';
}
export function nextOrderStates(status) {
  return (
    { PENDING_REVIEW: ['PROCESSING', 'CANCELLED'], PROCESSING: ['COMPLETED', 'CANCELLED'] }[
      status
    ] || []
  );
}
export function canManage(role) {
  return ['ADMIN', 'AGENT'].includes(role);
}
export function policyError(form, parent, now = new Date()) {
  if (!form.title?.trim() || !form.content?.trim() || !form.orgId)
    return '请填写政策名称、内容和下发组织。';
  const rate = Number(form.rate);
  if (form.rate === '' || !Number.isFinite(rate) || rate < 0 || rate > 100)
    return '佣金比例必须为 0–100 之间的数值。';
  if (!form.effectiveFrom) return '请选择生效时间。';
  const from = new Date(form.effectiveFrom).getTime(),
    to = form.effectiveTo ? new Date(form.effectiveTo).getTime() : Infinity;
  if (!Number.isFinite(from) || (form.effectiveTo && !Number.isFinite(to)) || to < from)
    return '失效时间应晚于生效时间。';
  if (parent) {
    if (rate > Number(parent.rate)) return '下级佣金比例不能超过上级授权比例。';
    if (parent.vehicleType !== form.vehicleType) return '下级政策车辆类型必须与上级一致。';
    if (from < new Date(parent.effectiveFrom).getTime()) return '下级政策不能早于上级政策生效。';
    if (parent.effectiveTo && to > new Date(parent.effectiveTo).getTime())
      return '下级政策有效期不能超出上级政策。';
  }
  return '';
}

export const orderAmount = (value) =>
  value === null || value === undefined ? '待人工核价' : '¥ ' + money(value);
export function buildQuoteInput(form) {
  const plan = form?.plan;
  const compulsory = plan === 'COMPULSORY';
  const input = {
    platformCode: form?.platformCode || '',
    plan,
    thirdPartyAmount: compulsory ? '0' : form?.thirdPartyAmount,
    driverAmount: compulsory ? '0' : form?.driverAmount,
    passengerAmount: compulsory ? '0' : form?.passengerAmount,
    medicalAmount: compulsory ? '0' : form?.medicalAmount,
  };
  // Only forward a catalog selection that was actually supplied to the form. The
  // legacy three plans must not acquire invented/default supplemental covers.
  if (Object.prototype.hasOwnProperty.call(form || {}, 'additionalCovers'))
    input.additionalCovers = { ...form.additionalCovers };
  if (form?.preparationId) input.preparationId = form.preparationId;
  return input;
}

export const catalogOffChoice = '__PROTOCOL_OFF__';
const catalogMainFields = {
  '102': 'thirdPartyAmount', '202': 'thirdPartyAmount',
  '103': 'driverAmount', '203': 'driverAmount',
  '104': 'passengerAmount', '204': 'passengerAmount',
  '73': 'medicalAmount', '78': 'medicalDriverAmount', '79': 'medicalPassengerAmount',
};
export function catalogRowKind(code) {
  if (code === 'BZ') return 'compulsory';
  if (code === '101' || code === '201') return 'loss';
  if (catalogMainFields[code]) return 'main';
  return 'additional';
}

export function catalogRowOptions(row) {
  const options = Array.isArray(row?.options) ? row.options : [];
  if (catalogRowKind(row?.code) !== 'main')
    return options.filter((choice) => choice?.label !== '不投保');
  // The supplier sometimes encodes 不投保 as amountEname=2. That is not a
  // two-yuan coverage limit and must never enter the amount selector.
  return options.filter((choice) => choice?.label !== '不投保' &&
    /^\d+$/.test(String(choice?.value)) && Number(choice.value) > 0);
}

// A prepared quote is an explicit selection from this exact supplier order's
// catalog. The supplier's `selected` flag is evidence to show, not a UI default.
export function preparedCatalogInput(form, preparation, choices = {}) {
  if (preparation?.status !== 'PREPARED' || !preparation.id ||
      !['0808', '0809'].includes(preparation.catalog?.riskType) ||
      !Array.isArray(preparation.catalog?.coverages))
    return { error: '本笔保司目录尚未准备完成，不能按目录报价。' };
  const rows = preparation.catalog.coverages;
  const codes = rows.map((row) => row?.code);
  if (new Set(codes).size !== rows.length || codes.some((code) => !code))
    return { error: '本笔保司目录险种代码不完整，请查询原准备结果。' };
  const input = { ...buildQuoteInput(form), preparationId: preparation.id,
    thirdPartyAmount: '0', driverAmount: '0', passengerAmount: '0',
    medicalAmount: '0', medicalDriverAmount: '0', medicalPassengerAmount: '0',
    additionalCovers: {} };
  if (form?.plan === 'COMPULSORY') return { input };
  const family = preparation.catalog.riskType === '0809' ? '20' : '10';
  const thirdCode = family + '2';
  const lossCode = family + '1';
  if (!rows.some((row) => row.code === thirdCode && catalogRowOptions(row).length))
    return { error: '本车目录没有当前方案所需的三者险档位，不能用旧固定保额代替。' };
  if (form?.plan === 'FULL' && !rows.some((row) => row.code === lossCode))
    return { error: '本车目录没有车损险，不能按保障增强方案报价。' };
  for (const row of rows) {
    const kind = catalogRowKind(row.code);
    const options = kind === 'loss' ? row.deductibleOptions || [] : catalogRowOptions(row);
    const protocolOff = kind === 'additional' && row.offSource === 'PROTOCOL' && Boolean(row.offAction);
    const protocolZero = kind === 'main' && row.code !== thirdCode &&
      row.offSource === 'PROTOCOL' && row.offAction === '0';
    const needsChoice = kind === 'additional'
      ? options.length > 0 || protocolOff
      : kind === 'main' ? options.length > 0 || protocolZero
        : kind === 'loss' && form?.plan === 'FULL' && options.length > 0;
    if (!needsChoice) continue;
    const chosen = choices[row.code];
    if (chosen === undefined || chosen === null || chosen === '')
      return { error: `请明确选择本车目录的「${row.name || row.code}」；不会默认使用第一档。` };
    if (kind === 'additional' && chosen === catalogOffChoice) {
      if (!protocolOff) return { error: `「${row.name || row.code}」没有可核实的关闭动作。` };
      input.additionalCovers[row.code] = row.offAction;
      continue;
    }
    if (kind === 'main' && chosen === catalogOffChoice) {
      if (!protocolZero) return { error: `「${row.name || row.code}」没有可核实的关闭动作。` };
      input[catalogMainFields[row.code]] = '0';
      continue;
    }
    if (!options.some((option) => option.value === chosen))
      return { error: `「${row.name || row.code}」档位已不在当前目录，请重新核对。` };
    if (kind === 'additional' || kind === 'loss') {
      input.additionalCovers[row.code] = chosen;
      continue;
    }
    if (!/^\d+$/.test(String(chosen)) || Number(chosen) <= 0)
      return { error: `「${row.name || row.code}」的保额不是可核实的正整数元。` };
    input[catalogMainFields[row.code]] = String(chosen);
  }
  if (!/^\d+$/.test(input.thirdPartyAmount) || Number(input.thirdPartyAmount) <= 0)
    return { error: '请从本车目录明确选择正数三者险保额。' };
  return { input };
}

export function coverageDetails(row = {}) {
  const present = (value) => value !== undefined && value !== null && value !== '';
  const amount = row.amount;
  const unit = row.unit || '元';
  const amountText = !present(amount)
    ? '未返回'
    : /^(?:\d+)(?:\.\d+)?$/.test(String(amount)) && unit === '元'
      ? `¥ ${money(amount)}`
      : `${amount}${row.unit ? ` ${row.unit}` : ''}`;
  return {
    name: row.name || row.coverageName || row.kindCName || '未命名险种',
    code: row.code || row.kindCode || '',
    amount: amountText,
    premium: present(row.premium) ? `¥ ${money(row.premium)}` : '未返回',
    serviceCount: present(row.serviceCount) ? `${row.serviceCount} 次` : null,
  };
}

export function maySaveAndRequote(session) {
  if (!session || session.status === 'CLOSED' || session.orderId || session.vehicleType !== 'CAR')
    return false;
  const quotes = session.quotes || [];
  if (quotes.some((quote) => ['PROCESSING', 'OUTCOME_UNKNOWN'].includes(quote.status)))
    return false;
  return ['QUOTED', 'FAILED', 'MANUAL_REQUIRED', 'EXPIRED', 'SUPERSEDED'].includes(quotes[0]?.status);
}

export function savedRequoteContextMatches({ sid, owner, activeSid, activeOwner, saved, current }) {
  const revision = Number(saved?.vehicleRevision);
  return Boolean(sid && owner && activeSid === sid && activeOwner === owner &&
    saved?.id === sid && current?.id === sid && Number.isSafeInteger(revision) && revision > 0 &&
    Number(current.vehicleRevision) === revision);
}

export function modelResolutionAllowed(preparation, sid, vehicleRevision, modelCode) {
  return Boolean(preparation?.status === 'MODEL_SELECTION_REQUIRED' &&
    preparation.sessionId === sid &&
    Number(preparation.vehicleRevision) === Number(vehicleRevision) &&
    modelCode && preparation.modelCandidates?.some((item) => item.modelCode === modelCode));
}

export function rememberModelResolution(storage, sid, pid, revision, modelCode, newKey) {
  const name = `tk-model-resolution-${sid}-${pid}`;
  const raw = storage.getItem(name);
  if (raw) {
    try {
      const saved = JSON.parse(raw);
      if (saved.revision === revision && saved.modelCode === modelCode &&
          typeof saved.key === 'string' && saved.key) return saved;
    } catch { /* Fail closed below. */ }
    throw new Error('本笔原单已有另一车型选择请求，不能改用新代码或编号；请查询原回执。');
  }
  const marker = { key: newKey(), revision, modelCode };
  storage.setItem(name, JSON.stringify(marker));
  return marker;
}
export function orderStateOptions(order, role) {
  if (!order) return [];
  const states = nextOrderStates(order.status);
  if (!order.quoteId && order.status === 'PROCESSING' && ['ADMIN', 'SERVICE'].includes(role))
    states.unshift('PROCESSING');
  return role === 'AGENT' && order.premiumConfirmed === false
    ? states.filter((s) => s !== 'COMPLETED')
    : states;
}
