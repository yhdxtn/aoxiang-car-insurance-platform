const validRevision = n => Number.isSafeInteger(n) && n >= 0;

// A form is bound to the login, session and revision it *opened* on. A detail poll never
// advances its revision. Neither a 409 nor an explicit reload is allowed to submit again.
export function createVehicleReview({ identity, put, get, blocked, tell }) {
  let draft;
  const current = d => d && draft === d && d.token && identity().token === d.token && identity().sid === d.sid;
  function clear() { draft = undefined; blocked(false); }
  function open(revision) { draft = { ...identity(), revision, seen: new Map(), stale: !validRevision(revision) }; blocked(draft.stale); }
  function remember(items) {
    if (!current(draft) || draft.stale) return;
    for (const {fileId, reviewMark} of items) {
      if (typeof fileId === 'string' && fileId && typeof reviewMark === 'string' && reviewMark)
        draft.seen.set(fileId, reviewMark);
    }
  }
  async function save(fields) {
    const d = draft;
    if (!current(d) || d.stale || d.pending) return;
    d.pending = true;
    try {
      const body = { ...fields, expectedVehicleRevision: d.revision };
      delete body.reviewedOcrDrafts;
      if (d.seen.size) body.reviewedOcrDrafts = Array.from(d.seen, ([fileId, reviewMark]) => ({fileId, reviewMark}));
      const result = await put('/sessions/' + encodeURIComponent(d.sid) + '/vehicle', body);
      if (current(d)) return result;
    } catch (e) {
      if (!current(d)) return;
      if (e.status === 409 && ['VEHICLE_REVISION_CHANGED', 'OCR_DRAFTS_CHANGED'].includes(e.code)) {
        d.stale = true;
        blocked(true);
      } else tell(e.message);
    } finally { d.pending = false; }
  }
  async function reload() {
    const d = draft;
    if (!current(d) || !d.stale || d.pending) return;
    d.pending = true;
    try {
      const result = await get('/sessions/' + encodeURIComponent(d.sid), { signal: new AbortController().signal });
      if (!current(d)) return;
      if (result?.id !== d.sid || !validRevision(result.vehicleRevision)) throw new Error();
      return result;
    } catch {
      if (current(d)) tell('未能读取最新资料，原表单已保留。请稍后重试。');
    } finally { d.pending = false; }
  }
  return { open, clear, remember, save, reload, revision: () => draft?.revision };
}
