const BASE = '/shared220/quote-only/taikang/web-quotes'
const modes = ['COMPULSORY', 'THIRD_PARTY', 'FULL']
const modeLabels = ['仅交强险', '交强险 + 三者', '全险']
const labels = {
  licenseNo: '车牌号', vin: '车架号', engineNo: '发动机号', modelName: '品牌型号',
  registrationDate: '初登日期', issueDate: '发证日期', useNature: '使用性质', seatCount: '座位数',
  name: '姓名', idNumber: '身份证号', phone: '联系电话', address: '地址',
  ownerName: '车主姓名', ownerIdNumber: '车主身份证号', idName: '身份证姓名',
  applicantName: '投保人姓名', applicantIdNumber: '投保人证件号', applicantAddress: '投保人地址',
  certificateAddress: '证件地址', email: '邮箱',
}
const fields = Object.entries(labels).map(([key, label]) => ({ key, label }))
const statuses = {
  PREPARING: '正在准备泰康原单', WAITING_WEB_COVERAGE: '请确认本车险种',
  QUOTING: '等待报价回执', QUOTED: '报价完成', MANUAL_REVIEW: '待人工核对',
  OUTCOME_UNKNOWN: '结果待核实', FAILED: '报价未完成',
}
const validId = (v) => typeof v === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v)

function uuid() {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('无法生成请求编号，请更新微信后重试'))
    if (!wx.getRandomValues) return fail()
    wx.getRandomValues({
      length: 16, fail,
      success({ randomValues }) {
        if (randomValues?.byteLength !== 16) return fail()
        const bytes = new Uint8Array(randomValues)
        bytes[6] = (bytes[6] & 15) | 64
        bytes[8] = (bytes[8] & 63) | 128
        const hex = Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('')
        resolve([hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-'))
      },
    })
  })
}

function visibleConfig(c, personal = false) {
  return c?.backendMode === 'shared220' && c?.mode === 'live' && c?.allowDemoLogin === false &&
    c?.miniContract === 'shared220-v1' && c?.quoteOnlyAvailable === true && c.readOnly === false &&
    (!personal || (c.dataSource === 'insurance-platform' && c.workbenchQuoteAvailable === true))
}
function canArchiveDocuments(c, personal = false) {
  return visibleConfig(c, personal) && c.dataSource === 'insurance-platform' &&
    c.ocrAvailable === true && c.documentEvidenceAvailable === true
}
function canQuote(user, config) {
  if (user?.principalType !== 'TENANT_USER' || !validId(user.userId) || !validId(user.tenant?.id)) return false
  if (user.workbenchCustomer === true)
    return visibleConfig(config, true) &&
      (user.roleAssignments === undefined || (Array.isArray(user.roleAssignments) && user.roleAssignments.length === 0))
  return (user.workbenchCustomer === false || user.workbenchCustomer === undefined) &&
    Array.isArray(user.enabledFeatures) && user.enabledFeatures.includes('QUOTE_MANAGEMENT') &&
    Array.isArray(user.roleAssignments) && ['ADMIN_QUOTE_OPERATE', 'ADMIN_QUOTE_VIEW'].every(code =>
      user.roleAssignments.some(a => a?.roleCode === code &&
        (a.scope === 'TENANT' || (a.scope === 'ORGANIZATION' && validId(a.organizationUnitId)))))
}
function snapshot(form) {
  const result = {}
  for (const { key } of fields) {
    if (typeof form[key] === 'string' && form[key].trim()) result[key] = form[key].trim()
  }
  return result
}
function readDraft(value, id, organizationId) {
  if (value?.id !== id || value.organizationId !== organizationId || !modes.includes(value.mode) ||
      !Number.isSafeInteger(value.version) || value.version < 1 || value.attemptId ||
      !value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields) ||
      Object.entries(value.fields).some(([key, v]) => !Object.hasOwn(labels, key) || typeof v !== 'string'))
    throw new Error('草稿已变更，请重新打开核对')
  return { draftId: id, version: value.version, form: snapshot(value.fields), mode: value.mode, dirty: false, stale: false }
}

const off = ['否', '不投保', '关']
const isLoss = code => ['101', '201'].includes(code)
const medicalParents = { 73: ['102', '202'], 78: ['103', '203'], 79: ['104', '204'] }
function catalog(detail) {
  const rows = detail.coverageOptions
  const result = { options: [], loss: '' }
  if (detail.mode === 'COMPULSORY') return result
  const invalid = { options: [], loss: '', error: '本单险种目录不完整或有重名项，请刷新后核对' }
  const clean = s => typeof s === 'string' && s.trim() && s === s.trim() && !/[\n\r\v\f\u0085\u2028\u2029,，;；:：=＝]/.test(s)
  if (!Array.isArray(rows) || !rows.length) return invalid
  const codes = new Set(), names = new Set(['动作', '险种为', '交强险', '驾乘险', '驾乘产品', '车损免赔额'])
  for (const row of rows) {
    const code = row?.kindCode
    if (typeof code !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(code) || codes.has(code) ||
        !clean(row.kindCName) || names.has(row.kindCName) || !['0', '1'].includes(String(row.isSelect))) return invalid
    codes.add(code)
    names.add(row.kindCName)
    const loss = isLoss(code)
    if (loss) result.loss = row.kindCName
    if (loss && detail.mode !== 'FULL') continue
    // Only these add-ons require vehicle loss unconditionally; multi-parent services may still apply.
    if (detail.mode === 'THIRD_PARTY' && ['106', '205'].includes(code)) continue
    const list = loss ? row.deductibleAmounts : row.amounts
    if (!Array.isArray(list) || !list.length) continue
    const options = list.map(o => o?.amountCname)
    if (options.every(v => off.includes(v))) continue
    if (!options.every(clean) || new Set(options).size !== options.length ||
        list.some(o => !['number', 'string'].includes(typeof o.amountEname) || !String(o.amountEname).trim())) return invalid
    // Only a unique caption in this row can be suggested. The picker always starts empty.
    const recommendedLabel = Object.hasOwn(row, 'recommendedLabel') && options.includes(row.recommendedLabel)
      ? row.recommendedLabel : ''
    result.options.push({ code, name: loss ? '车损免赔额' : row.kindCName, options, recommendedLabel, selected: '' })
  }
  if (detail.mode === 'FULL' && !result.loss) return invalid
  const main = result.options.filter(o => ['102', '202'].includes(o.code))
  if (main.length !== 1 || (detail.mode === 'FULL' && !codes.has(main[0].code === '102' ? '101' : '201')) ||
      (codes.has('101') && codes.has('201')) || (codes.has('102') && codes.has('202'))) return invalid
  return result
}

function coverageText(detail, choices) {
  // Translate only the current order's catalog captions, as expected by TaikangCoverageReply.
  const result = catalog(detail)
  if (result.error) throw new Error(result.error)
  const lines = ['动作:/model', '险种为:', '交强险:是', '驾乘险:否']
  if (result.loss) lines.push(result.loss + ': ' + (detail.mode === 'FULL' ? '是' : '否'))
  const selections = new Map()
  for (const row of result.options) {
    const selected = choices.find(o => o.code === row.code)?.selected
    if (!row.options.includes(selected)) throw new Error('请选择' + row.name)
    selections.set(row.code, selected)
    lines.push(row.name + ': ' + selected)
  }
  // Read actual limits from this order's catalog. An explicit off caption can carry a nonzero switch code.
  const limit = code => {
    const caption = selections.get(code)
    if (!caption) return undefined
    if (off.includes(caption)) return 0
    const row = detail.coverageOptions.find(o => o.kindCode === code)
    return Number(row.amounts.find(o => o.amountCname === caption).amountEname)
  }
  for (const [code, parents] of Object.entries(medicalParents)) {
    if (!(limit(code) > 0)) continue
    const parent = result.options.find(o => parents.includes(o.code) && limit(o.code) === 0)
    if (parent) throw new Error(parent.name + '未投保，请调整' + result.options.find(o => o.code === code).name + '或对应主险')
  }
  return lines.join('\n')
}

function receipt(value, expectedId, draftId) {
  if (!validId(value?.id) || expectedId && value.id !== expectedId ||
      draftId && value.draftId !== draftId || !Object.hasOwn(statuses, value.status) ||
      !Number.isSafeInteger(value.version) || value.version < 0 || !modes.includes(value.mode))
    throw new Error('原报价回执不匹配，请按原编号重新查询')
  const amount = String(value.totalPremium ?? '')
  const reference = value.insurerQuoteReference
  return {
    id: value.id, status: value.status, label: statuses[value.status],
    mode: value.mode, modeLabel: modeLabels[modes.indexOf(value.mode)], version: value.version,
    totalPremium: /^\d+(\.\d{1,2})?$/.test(amount) ? '¥ ' + amount : '未提供',
    insurerQuoteReference: typeof reference === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(reference) ? reference : '',
    outcomeCode: /^[A-Z0-9_]{1,100}$/.test(value.outcomeCode || '') ? value.outcomeCode : '',
  }
}

const ocrKey = {
  plateNo: 'licenseNo', vin: 'vin', engineNo: 'engineNo', brandModel: 'modelName',
  registerDate: 'registrationDate', issueDate: 'issueDate', ownerName: 'ownerName',
  idNumber: 'idNumber', address: 'address', phone: 'phone', useNature: 'useNature', seatCount: 'seatCount',
}
function candidates(receipt, index) {
  if (!['RECOGNIZED', 'MANUAL_REQUIRED'].includes(receipt?.status)) throw new Error('识别结果不完整，请人工核对')
  const rows = []
  for (const [prop, key] of Object.entries(ocrKey)) {
    const value = String(receipt.vehicle?.[prop] ?? '').trim()
    const review = receipt.reviewFields?.includes(prop)
    if (!value && !review) continue
    const sensitive = ['idNumber', 'phone', 'address', 'ownerName', 'vin'].includes(key)
    const preview = sensitive && value ? '••••' + (value.length > 5 ? value.slice(-4) : '') : value
    rows.push({ key, value, preview, label: labels[key], source: index + 1, review: !!review })
  }
  return rows
}
function imageBody(file) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('请选择不超过 10MB 的 JPG、PNG 或 WEBP 图片'))
    wx.getFileSystemManager().readFile({
      filePath: file.path, encoding: 'base64', fail,
      success({ data }) {
        if (typeof data !== 'string' || data.length > 13981016) return fail()
        const mimeType = data.startsWith('/9j/') ? 'image/jpeg' : data.startsWith('iVBORw0KGgo')
          ? 'image/png' : /^UklGR.{6}XRUJQ/.test(data) ? 'image/webp' : ''
        if (!mimeType) return fail()
        resolve({ mimeType, imageBase64: data, documentType: 'AUTO' })
      },
    })
  })
}
module.exports = {
  BASE, fields, labels, modes, modeLabels, validId, uuid, visibleConfig, canArchiveDocuments, canQuote, snapshot, readDraft,
  catalog, coverageText, receipt, candidates, imageBody,
}
