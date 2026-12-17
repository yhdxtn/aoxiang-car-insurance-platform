// IDs and plan amounts only: never persist vehicle or customer details here.
const settled = (status) => ['QUOTED', 'FAILED', 'MANUAL_REQUIRED', 'EXPIRED', 'SUPERSEDED'].includes(status)
function matchPending(pending, quotes) {
  if (!pending) return null
  if (pending.resultId) return quotes.find((q) => q.id === pending.resultId)
  if (pending.key) return quotes.find((q) => q.idempotencyKey === pending.key)
  // A different device may have submitted another quote. An unidentifiable
  // legacy marker requires manual reconciliation, not a guess by list position.
  return null
}
function reusable(quote, record, signature) {
  if (!quote || quote.status !== 'QUOTED' || !record || record.id !== quote.id || record.signature !== signature) return false
  const expiry = Date.parse(quote.validUntil)
  return Number.isFinite(expiry) && expiry > Date.now()
}
module.exports = { settled, matchPending, reusable }
