// A review draft belongs to one open session and is never written to storage.
export const ocrLabels = Object.freeze({
  plateNo: '车牌号', vin: '车架号', engineNo: '发动机号', brandModel: '品牌型号',
  registerDate: '注册日期', issueDate: '发证日期', ownerName: '车主姓名',
  idNumber: '证件号码', address: '证件地址', seatCount: '核定座位数', useNature: '使用性质',
});
const text = (v) => v == null ? '' : String(v).trim();
const normalized = (key, v) => ['vin', 'idNumber', 'plateNo'].includes(key) ? text(v).toUpperCase() : text(v);

export function reviewOcr(draft, saved, incoming, unresolved = {}, touched) {
  const fields = { ...draft }, conflicts = { ...unresolved };
  for (const key of Object.keys(ocrLabels)) {
    const raw = incoming?.[key];
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const candidate = normalized(key, raw);
    if (!candidate || candidate === normalized(key, fields[key])) continue;
    // A human may have cleared an OCR suggestion even when the database was blank.
    if (!text(fields[key]) && !text(saved?.[key]) && !conflicts[key] && !touched?.has(key)) {
      fields[key] = raw;
    } else {
      const alternatives = conflicts[key] || [];
      if (!alternatives.some(v => normalized(key, v) === candidate))
        conflicts[key] = [...alternatives, raw];
    }
  }
  return { fields, conflicts };
}

export function chooseOcr(draft, unresolved, key, candidate) {
  if (!Object.hasOwn(unresolved, key)) return { fields: draft, conflicts: unresolved };
  const { [key]: choices, ...conflicts } = unresolved;
  // Omitted candidate means keep the current form value, including manual edits since OCR.
  if (candidate === undefined) return { fields: draft, conflicts };
  if (!choices.includes(candidate)) return { fields: draft, conflicts: unresolved };
  return { fields: { ...draft, [key]: candidate }, conflicts };
}

export function candidateLabel(key, value) {
  const v = text(value);
  if (key === 'idNumber') return v.length > 7 ? v.slice(0, 3) + '…' + v.slice(-4) : '证件号候选';
  if (key === 'address') return '证件地址候选（填入后核对全文）';
  return v;
}
