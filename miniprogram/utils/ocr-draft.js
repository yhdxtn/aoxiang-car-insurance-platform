// Page-local review only. Neither source values nor conflicts belong in storage or logs.
const labels = {
  plateNo: '车牌号', vin: '车架号', engineNo: '发动机号', brandModel: '品牌型号',
  registerDate: '注册日期', issueDate: '发证日期', ownerName: '车主姓名', idNumber: '身份证号',
  address: '证件地址', phone: '手机号', seatCount: '座位数', useNature: '使用性质',
}
const keys = Object.keys(labels)
const text = v => v == null ? '' : String(v).trim()
const normalize = (key, v) => ['plateNo','vin','idNumber'].includes(key) ? text(v).toUpperCase() : text(v)
function candidateLabel(key,v) {
  const s=text(v)
  if (key==='idNumber' || key==='phone') return s.length>7 ? s.slice(0,3)+'…'+s.slice(-4) : '证件信息候选'
  return key==='address' ? '地址候选（选用后查看）' : s
}
function merge(form, saved, result, conflicts, touched) {
  const fields={...form}, choices={...conflicts}
  const flagged=keys.filter(k=>Array.isArray(result.reviewFields)&&result.reviewFields.includes(k))
  for (const k of keys) {
    const v=result.vehicle?.[k]
    if (result.status!=='RECOGNIZED' || flagged.includes(k) || !['string','number'].includes(typeof v)) continue
    const norm=normalize(k,v)
    if (!norm || norm===normalize(k,fields[k])) continue
    if (!text(fields[k]) && !text(saved?.[k]) && !choices[k] && !touched?.has(k)) fields[k]=v
    else if (!(choices[k]||[]).some(x=>normalize(k,x)===norm)) choices[k]=[...(choices[k]||[]),v]
  }
  return {fields,choices,flagged}
}
const rows = choices => Object.keys(choices).map(key=>({
  key, label:labels[key], candidates:choices[key].map((v,index)=>({index,label:candidateLabel(key,v)})),
}))
module.exports={labels,keys,merge,rows}
