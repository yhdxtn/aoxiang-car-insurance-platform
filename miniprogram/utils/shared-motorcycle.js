const { validId } = require('./shared-quote')
const BASE = '/shared220/quote-only/taikang/motorcycles'
const vehicleType = '普通二轮摩托车'
const commands = ['120', '156']
const colors = [
  { code: '', name: '未填写' }, { code: '001', name: '白' }, { code: '002', name: '灰' },
  { code: '003', name: '黄' }, { code: '004', name: '粉' }, { code: '005', name: '红' },
  { code: '006', name: '紫' }, { code: '007', name: '绿' }, { code: '008', name: '蓝' },
  { code: '009', name: '棕' }, { code: '010', name: '黑' }, { code: '999', name: '其他' },
]
const sections = [
  { title: '行驶证', fields: [
    { key: 'licenseNo', label: '车牌号' }, { key: 'vin', label: '车架号' },
    { key: 'engineNo', label: '发动机号' }, { key: 'modelName', label: '完整品牌型号' },
    { key: 'registrationDate', label: '初登日期', date: true },
    { key: 'issueDate', label: '发证日期', date: true },
    { key: 'seatCount', label: '核定座位数', type: 'number' },
  ] },
  { title: '车主资料', fields: [
    { key: 'name', label: '姓名' }, { key: 'idNumber', label: '身份证号', type: 'idcard' },
    { key: 'address', label: '身份证地址' }, { key: 'phone', label: '手机号', type: 'number' },
  ] },
  { title: '车辆补充资料 · 选填', fields: [
    { key: 'curingQuality', label: '整备质量 (kg)', type: 'number', optional: true },
    { key: 'powerKw', label: '功率 (kW)', type: 'digit', optional: true },
  ] },
]
const fields = sections.flatMap(section => section.fields)

function sharedOrigin(target) {
  return target.sharedOnly === true && !target.readOnlyProxy && /^https:\/\//.test(target.base)
}
function visibleConfig(config, personal) {
  return personal === true && config?.backendMode === 'shared220' && config.mode === 'live' &&
    config.allowDemoLogin === false && config.miniContract === 'shared220-v1' &&
    config.dataSource === 'insurance-platform' && config.readOnly === false &&
    config.quoteOnlyAvailable === true && config.workbenchMotorcycleQuoteAvailable === true
}
function canQuote(user) {
  return user?.workbenchCustomer === true && user.principalType === 'TENANT_USER' &&
    validId(user.userId) && validId(user.tenant?.id) &&
    (user.roleAssignments === undefined || (Array.isArray(user.roleAssignments) && !user.roleAssignments.length))
}
function allowedRoute(method, path) {
  if (!path.startsWith(BASE)) return false
  const route = path.slice(BASE.length)
  if (!route) return method === 'POST'
  if (!route.startsWith('/')) return false
  const parts = route.slice(1).split('/')
  if (method === 'GET') {
    if (parts.length === 1) return parts[0] === 'accounts' || validId(parts[0])
    return parts.length === 2 && parts[0] === 'idempotency' && validId(parts[1])
  }
  return method === 'POST' && parts.length === 2 && validId(parts[0]) && parts[1] === 'coverage'
}
function snapshot(form) {
  if (!commands.includes(form?.commandTotal)) throw new Error('请选择原报价指令')
  const result = { vehicleType, commandTotal: form.commandTotal }
  for (const field of fields) {
    const value = typeof form[field.key] === 'string' ? form[field.key].trim() : ''
    if (!value && field.optional) continue
    if (!value) throw new Error('请填写' + field.label)
    if (value.length > 300 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error('请核对' + field.label)
    if (field.date && (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value))
      throw new Error('请核对' + field.label)
    if ((field.key === 'phone' && !/^1[3-9]\d{9}$/.test(value)) ||
        (field.key === 'seatCount' && !/^[1-9]\d?$/.test(value)) ||
        (field.type === 'digit' && (!/^\d+(\.\d+)?$/.test(value) || !(Number(value) > 0))) ||
        (field.type === 'number' && !/^[1-9]\d*$/.test(value))) throw new Error('请核对' + field.label)
    result[field.key] = value
  }
  if (form.colorCode) {
    if (!colors.some(row => row.code === form.colorCode)) throw new Error('请核对车身颜色')
    result.colorCode = form.colorCode
  }
  return result
}
function validBody(method, path, data) {
  if (method === 'GET') return data === undefined
  if (!validId(data?.idempotencyKey) || data.confirmed !== true) return false
  if (path !== BASE) return Object.keys(data).length === 3 && data.expectedVersion === 1
  if (Object.keys(data).length !== 5 || !validId(data.accountId) || data.confirmSupplierOriginalOrder !== true) return false
  try {
    const checked = snapshot(data.fields)
    return Object.keys(checked).length === Object.keys(data.fields).length &&
      Object.entries(checked).every(([key, value]) => data.fields[key] === value)
  } catch (_) { return false }
}

const statuses = {
  PREPARING: '正在准备泰康原单', WAITING_WEB_COVERAGE: '请确认交强险算费', QUOTING: '正在算费',
  QUOTED: '报价完成', MANUAL_REVIEW: '待人工核对', OUTCOME_UNKNOWN: '结果待核实', FAILED: '报价未完成',
}
function cents(value) {
  if (value == null) return null
  if (!['number', 'string'].includes(typeof value) || !/^\d{1,12}(\.\d{1,2})?$/.test(String(value)))
    throw new Error('报价金额格式异常，请查询原单核对')
  const [integer, decimal = ''] = String(value).split('.')
  return Number(integer) * 100 + Number(decimal.padEnd(2, '0'))
}
function money(amount) {
  return amount == null ? '未提供' : '¥ ' + (amount / 100).toFixed(2)
}
// web_version is the stage counter. The frozen personal input revision never changes.
const versions = { PREPARING: [0], WAITING_WEB_COVERAGE: [1], QUOTING: [2], QUOTED: [3],
  FAILED: [1, 3], MANUAL_REVIEW: [1, 3], OUTCOME_UNKNOWN: [1, 3] }
function receipt(value, expectedId) {
  if (!validId(value?.id) || (expectedId && value.id !== expectedId) ||
      typeof value.status !== 'string' || !Object.hasOwn(statuses, value.status) ||
      !versions[value.status].includes(value.version))
    throw new Error('原单或版本不匹配，请查询原报价')
  const result = { id: value.id, version: value.version, status: value.status, label: statuses[value.status] }
  if (value.status !== 'QUOTED') return result
  const premium = cents(value.compulsoryPremium), tax = cents(value.vehicleTax), total = cents(value.totalPremium)
  if (premium === 0 || total === 0 || (premium != null && tax != null && total != null && premium + tax !== total))
    throw new Error('报价金额待核对，请查询原单')
  const ref = value.insurerQuoteReference
  return { ...result, compulsoryPremium: money(premium), vehicleTax: money(tax), totalPremium: money(total),
    insurerQuoteReference: typeof ref === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(ref) ? ref : '' }
}

module.exports = { BASE, vehicleType, commands, sections, fields, colors, sharedOrigin, visibleConfig, canQuote,
  allowedRoute, snapshot, validBody, receipt }
