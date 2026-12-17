// Client-side recovery is advisory; the server's row lock/unique key is authoritative.
const complete = new Set(['QUOTED', 'FAILED', 'MANUAL_REQUIRED', 'SUPERSEDED', 'EXPIRED'])
const conflicts = new Set(['QUOTE_STATE_PENDING', 'QUOTE_ALREADY_AVAILABLE'])
const markerName = sid => 'tk-quote-' + sid
// Explicit user action only. This endpoint reads the original gateway journal;
// even an older/missing endpoint must never fall back to the submit endpoint.
export async function checkOriginalResult(sid, quote, post, refresh) {
  if (!sid || !quote?.id || !['PROCESSING','OUTCOME_UNKNOWN'].includes(quote.status)) {
    return refresh()
  }
  try {
    return await post('/sessions/'+encodeURIComponent(sid)+'/quotes/'+encodeURIComponent(quote.id)+'/check-result', {}, {timeout:10000})
  } finally {
    await refresh()
  }
}
function load(storage, sid) {
  const raw = storage.getItem(markerName(sid))
  if (raw === null) return null
  try {
    const value = JSON.parse(raw)
    if (typeof value.key === 'string' && value.key.length) return value
  } catch {}
  throw new Error('本机请求记录无法读取，请先核对原报价。')
}
function save(storage, sid, value) { storage.setItem(markerName(sid), JSON.stringify(value)) }
function clear(storage, sid, key) {
  if (load(storage, sid)?.key === key) storage.removeItem(markerName(sid))
}
export function reconcileAttempt(storage, detail) {
  const marker = load(storage, detail.id)
  if (!marker) return null
  return reconcileKnown(storage, detail, marker)
}
function reconcileKnown(storage, detail, marker) {
  const match = detail.quotes?.find(q => marker.existingQuoteId ? q.id === marker.existingQuoteId : q.idempotencyKey === marker.key)
  if (match && complete.has(match.status)) clear(storage, detail.id, marker.key)
  return match || null
}
// Only persist a fingerprint of non-secret plan settings. A free-text manual note is
// never written to browser storage; insecure contexts without WebCrypto may query only.
async function signature(body) {
  const entries = Object.entries(body).filter(([,v]) => v !== undefined).sort(([a],[b]) => a.localeCompare(b))
  const value = JSON.stringify(entries)
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2,'0')).join('')
  }
  const safe = ['platformCode','plan','thirdPartyAmount','driverAmount','passengerAmount','medicalAmount','totalPremium','vehicleRevision']
  return entries.every(([k,v]) => safe.includes(k) && /^[A-Z0-9_.-]{0,50}$/.test(String(v)) || k === 'manualNote' && v === '') ? value : null
}
export async function submitReviewedQuote({storage, sid, input, newKey, read, send, confirmRetry}) {
  const stamp = await signature(input)
  let marker = load(storage, sid)
  async function lookup() {
    const detail = await read()
    if (detail?.id !== sid || !Array.isArray(detail.quotes)) throw new Error('无法核对原报价，请刷新会话后再试。')
    return reconcileKnown(storage, detail, marker)
  }
  if (marker) {
    const found = await lookup()
    if (found) return found
    if (marker.existingQuoteId || !stamp || !(marker.stamp === stamp || (marker.body && await signature(marker.body) === stamp)))
      throw new Error('未确认上一笔报价，不能更换方案或请求编号。请先核对原记录。')
    if (!await confirmRetry()) throw new Error('未再次提交，请稍后刷新查询原报价。')
  } else {
    marker = {key:newKey(), stamp}
    save(storage, sid, marker)
  }
  let result
  try {
    result = await send({...input, idempotencyKey:marker.key})
  } catch (error) {
    if (conflicts.has(error.code)) {
      if (error.existingQuoteId) {
        marker = {...marker, existingQuoteId:error.existingQuoteId}
        save(storage, sid, marker)
      }
    } else if (error.code === 'VEHICLE_REVISION_CHANGED' || [400,403,404,413,415,422,429].includes(error.status)) {
      clear(storage, sid, marker.key)
      throw error
    }
    // Transport/unknown outcome or known conflict: GET only. Never resend in catch.
    const original = await lookup().catch(() => null)
    if (original) return original
    throw new Error(error.status === 401 ? '登录状态已过期，请重新登录后查询原报价。' : '未能确认原报价结果，请刷新会话或联系人工核对，不要另建报价。')
  }
  if (complete.has(result?.status)) clear(storage, sid, marker.key)
  return result
}
