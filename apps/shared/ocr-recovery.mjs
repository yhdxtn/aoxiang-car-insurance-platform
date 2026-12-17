import { ocrLabels, reviewOcr } from './ocr-draft.mjs';

export const hasPendingOcr = detail => Number.isSafeInteger(detail?.pendingOcrDraftCount) && detail.pendingOcrDraftCount > 0;
const changed = '资料版本已变更，本次未恢复。请刷新会话后重新核对。';

// Only the explicit click invokes GET. Keep no document values, files or tokens in storage.
export function createOcrRecovery({ context, get, busy, apply, tell }) {
  let active;
  function cancel() {
    if (!active) return;
    const old = active;
    active = undefined;
    old.abort();
    busy(false);
  }
  async function recover() {
    const start = context();
    if (active || !start.allowed || !start.sid || !start.token || !Number.isSafeInteger(start.revision)) return;
    const req = active = new AbortController();
    const same = () => active === req && context().sid === start.sid && context().token === start.token;
    busy(true);
    try {
      const result = await get('/sessions/' + encodeURIComponent(start.sid) + '/ocr-drafts', { signal: req.signal });
      if (!same()) return;
      const now = context();
      if (!now.allowed) return;
      if (now.revision !== start.revision || result?.vehicleRevision !== start.revision) return tell(changed);
      if (now.formRevision != null && now.formRevision !== start.revision)
        return tell('当前表单仍基于旧版资料，已保留手工修改。请核对后重新打开本会话，再恢复草稿。');
      if (!Array.isArray(result?.items)) throw new Error();
      const seen = new Set();
      const items = result.items.filter(item => {
        if (!item?.fileId || seen.has(item.fileId) || item.status !== 'RECOGNIZED' ||
            !item.vehicle || typeof item.vehicle !== 'object' || Array.isArray(item.vehicle)) return false;
        seen.add(item.fileId);
        return true;
      });
      if (!items.length) return tell('当前没有可恢复的识别草稿，请刷新会话。');
      apply(items);
    } catch {
      if (same() && context().allowed) tell('未能读取识别草稿，请刷新会话后重试；已有表单未修改。');
    } finally {
      if (active === req) { active = undefined; busy(false); }
    }
  }
  return { recover, cancel };
}

// Merge into the live form (including edits made while GET was in flight), not the click-time snapshot.
export function mergeRecovered(items, draft, saved, conflicts, touched, previousReview = []) {
  let next = { fields: draft, conflicts };
  const flagged = new Set(previousReview);
  for (const item of items) {
    const skip = new Set(Array.isArray(item.reviewFields) ? item.reviewFields.filter(k => Object.hasOwn(ocrLabels, k)) : []);
    for (const key of skip) flagged.add(key);
    const clear = Object.fromEntries(Object.entries(item.vehicle).filter(([key]) => !skip.has(key)));
    next = reviewOcr(next.fields, saved, clear, next.conflicts, touched);
  }
  return { ...next, reviewFields: [...flagged] };
}
