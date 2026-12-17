// Client-side projection of the server carrier catalog.
//
// The catalogue is advisory; the backend remains the authority for access,
// account binding and quote execution. These three channels are intentionally
// kept out of the mini-program even if an old/partial catalogue reports them
// as ready: 220 currently has no independently verified quote-only contract
// for them, and their supplier flows can continue into underwriting/payment.
const OFFLINE_ONLY = Object.freeze(new Set([
  'XINBAO_API',
  'MC_SUNSHINE',
  'MC_DADI',
]))

const VEHICLE_CODES = Object.freeze({
  CAR: new Set(['XINBAO_API']),
  MOTORCYCLE: new Set(['MC_SUNSHINE', 'MC_DADI']),
  TRUCK: new Set(),
})

function capability(item, vehicleType) {
  return (item && Array.isArray(item.capabilities) ? item.capabilities : [])
    .find((entry) => entry && entry.vehicleType === vehicleType)
}

function isReady(item, vehicleType) {
  const cap = capability(item, vehicleType)
  return !!item && item.enabled === true && item.lifecycleStatus === 'ACTIVE' &&
    item.adapterStatus === 'READY' && item.quoteReady === true && cap?.status === 'READY'
}

function project(items, vehicleType) {
  const rows = Array.isArray(items) ? items.filter(Boolean) : []
  const blockedCodes = VEHICLE_CODES[vehicleType] || new Set()
  const ready = rows.filter((item) => isReady(item, vehicleType) && !OFFLINE_ONLY.has(item.platformCode))
  const unavailable = rows
    .filter((item) => blockedCodes.has(item.platformCode) || (item.enabled === true && !isReady(item, vehicleType)))
    .map((item) => ({
      platformCode: String(item.platformCode || ''),
      displayName: String(item.displayName || item.platformCode || '报价平台'),
      reason: blockedCodes.has(item.platformCode)
        ? '220 当前未提供可隔离的纯报价接口，暂保持禁用。'
        : String(item.readinessMessage || item.notes || '当前渠道未就绪，需人工处理。'),
    }))
  return { ready, unavailable }
}

function hint(unavailable, vehicleType) {
  if (!Array.isArray(unavailable) || unavailable.length === 0) return ''
  const codes = new Set(unavailable.map((item) => item && item.platformCode))
  if (vehicleType === 'MOTORCYCLE' && [...codes].some((code) => OFFLINE_ONLY.has(code)))
    return '阳光/大地摩托暂保持禁用，当前由客服人工办理。'
  if (vehicleType === 'CAR' && codes.has('XINBAO_API'))
    return '鑫宝普通车暂保持禁用，待独立纯报价合同确认后再开放。'
  return '部分报价渠道当前未就绪，请由客服人工核对。'
}

module.exports = { OFFLINE_ONLY, capability, isReady, project, hint }
