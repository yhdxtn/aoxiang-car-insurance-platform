<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { get, post, request, uid } from '../api.js';
import { canUseSharedOcr, canUseSharedTaikangQuote, isWorkbenchCustomer } from '../shared220.js';
import { canUseWorkbenchDocuments, canUseWorkbenchQuote } from '../../../shared/shared220-personal.mjs';
import { submitComposerOnEnter } from '../../../shared/quote-composer.mjs';
import Icon from '../components/Icon.vue';
import Modal from '../components/Modal.vue';

const props = defineProps({ user: Object, sharedConfig: Object, quoteOnlyAvailable: Boolean, ocrAvailable: Boolean, documentEvidenceAvailable: Boolean, assistantAvailable: Boolean, notify: Function });
const base = '/shared220/quote-only/taikang/web-quotes';
const personal = computed(() => isWorkbenchCustomer(props.user));
const enabled = computed(() => personal.value ? canUseWorkbenchQuote(props.user, props.sharedConfig)
  : canUseSharedTaikangQuote(props.user, props.quoteOnlyAvailable));
const ocrEnabled = computed(() => personal.value ? canUseWorkbenchDocuments(props.user, props.sharedConfig)
  : canUseSharedOcr(props.user, props.ocrAvailable));
const assistantEnabled = computed(() => canUseSharedOcr(props.user, props.assistantAvailable));
const archiveEnabled = computed(() => enabled.value && ocrEnabled.value && (personal.value || props.documentEvidenceAvailable));
const assistantBusy = ref(false), assistantError = ref(''), assistantResult = ref(null), assistantTopic = ref('MATERIALS');
const vehicleType = ref('CAR');
async function askAssistant() {
  if (!assistantEnabled.value || assistantBusy.value) return;
  assistantBusy.value = true; assistantError.value = ''; assistantResult.value = null;
  try { assistantResult.value = await post('/shared220/assistant',{vehicleType:vehicleType.value,topic:assistantTopic.value},{timeout:25000}); }
  catch (e) { assistantError.value = e.message; }
  finally { assistantBusy.value = false; }
}
const busy = ref(false), error = ref(''), organizations = ref([]), accounts = ref([]), attempts = ref([]), drafts = ref([]);
const organizationId = ref(''), accountId = ref(''), detail = ref(null), choices = ref({});
const coverageAttempt = ref(null);
const draft = ref(null), draftMessage = ref('');
const reviewed = ref(false);
const originalImage = ref('');
let loadedOrganizationId = null;
function emptyForm() {
  return {
    mode: 'FULL', name: '', idNumber: '', licenseNo: '', vin: '', engineNo: '', modelName: '',
    registrationDate: '', issueDate: '', seatCount: '', ownerName: '', idName: '',
    ownerIdNumber: '', applicantName: '', applicantIdNumber: '', applicantAddress: '',
    certificateAddress: '', useNature: '', address: '', phone: '', email: '',
  };
}
const uncertain = ref(null),
  ocrBusy = ref(false), ocrError = ref(''), ocrCandidates = ref([]), pendingImages = ref([]), ocrComposer = ref(null),
  form = ref(emptyForm());

const statusText = {
  PREPARING: '正在准备泰康原单',
  WAITING_WEB_COVERAGE: '原单已准备，等待人工选择目录',
  QUOTING: '已提交泰康报价，等待回执',
  QUOTED: '报价完成',
  MANUAL_REVIEW: '需要人工核对',
  OUTCOME_UNKNOWN: '结果待核实，请先查询原编号',
  FAILED: '报价准备或报价失败',
};
const coverRows = computed(() => {
  if (!detail.value || detail.value.status !== 'WAITING_WEB_COVERAGE') return [];
  const rows = Array.isArray(detail.value.coverageOptions) ? detail.value.coverageOptions : [];
  if (form.value.mode === 'COMPULSORY') return [];
  return rows.flatMap((row) => {
    const code = String(row.kindCode || '');
    if (['101', '201'].includes(code)) {
      if (form.value.mode !== 'FULL') return [];
      const options = Array.isArray(row.deductibleAmounts) ? row.deductibleAmounts : [];
      return options.length ? [{ code: `deductible-${code}`, name: '车损免赔额', options }] : [];
    }
    const options = Array.isArray(row.amounts) ? row.amounts : [];
    return options.length && row.kindCName ? [{ code, name: row.kindCName, options }] : [];
  });
});
const quoteAmountRows = computed(() => Array.isArray(detail.value?.returnedAmounts)
  ? detail.value.returnedAmounts
  : Object.entries(detail.value?.returnedAmounts || {}).map(([name, amount]) => ({ name, amount })));

let ocrGeneration = 0;
function closeOriginal() {
  if (originalImage.value) URL.revokeObjectURL(originalImage.value);
  originalImage.value = '';
}
function clearOcr() {
  closeOriginal();
  ocrGeneration++;
  ocrBusy.value = false;
  ocrError.value = '';
  pendingImages.value = [];
  ocrCandidates.value = [];
}
function clearQuoteState() {
  reviewed.value = false;
  detail.value = null;
  choices.value = {};
  uncertain.value = null;
  coverageAttempt.value = null;
  form.value = emptyForm();
  draft.value = null;
  draftMessage.value = '';
  clearOcr();
}
const ocrFieldLabels = {
  licenseNo: '车牌', vin: '车架号', engineNo: '发动机号', modelName: '品牌型号',
  registrationDate: '初登日期', issueDate: '发证日期', ownerName: '车主姓名', idNumber: '身份证号',
  address: '地址', phone: '联系电话', useNature: '使用性质', seatCount: '座位数',
};
const ocrRows = computed(() => ocrCandidates.value.flatMap((item) => {
  const keys = new Set([...Object.keys(item.fields || {}), ...(item.reviewFields || [])]);
  return [...keys].map((key) => ({
    id: `${item.id}:${key}`, key, value: item.fields?.[key] || '', label: ocrFieldLabels[key] || key,
    fileName: item.fileName, review: (item.reviewFields || []).includes(key),
  }));
}));
const ocrFieldMap = {
  plateNo: 'licenseNo', vin: 'vin', engineNo: 'engineNo', brandModel: 'modelName',
  registerDate: 'registrationDate', issueDate: 'issueDate', ownerName: 'ownerName',
  idNumber: 'idNumber', address: 'address', phone: 'phone', useNature: 'useNature', seatCount: 'seatCount',
};
function appendCandidate(id, fileName, result, draftId = null) {
  const fields = {};
  for (const [sourceKey, value] of Object.entries(result?.vehicle || {})) {
    const key = ocrFieldMap[sourceKey];
    if (key && value !== '' && value !== null && value !== undefined) fields[key] = String(value);
  }
  const reviewFields = (result?.reviewFields || []).map((key) => ocrFieldMap[key]).filter(Boolean);
  const row = { id, fileName, fields, reviewFields, draftId,
    message: result?.message || ({ DRIVING_LICENSE: '行驶证', ID_CARD: '身份证' })[result?.documentType] || '请人工核对' };
  ocrCandidates.value = [...ocrCandidates.value.filter((item) => item.id !== id), row];
}
function documentPath(draftId, imageId = '') {
  return `${base}/drafts/${encodeURIComponent(draftId)}/documents${imageId ? '/' + encodeURIComponent(imageId) : ''}`;
}
async function loadEvidence(draftId) {
  if (!archiveEnabled.value || !draftId) return;
  const generation = ocrGeneration;
  const rows = await get(documentPath(draftId), { cacheTtl: 0 });
  if (generation !== ocrGeneration) return;
  if (!Array.isArray(rows)) throw new Error('220 返回的证件记录格式不兼容。');
  rows.forEach((row, index) => appendCandidate(row.id, `证件 ${index + 1}`, row.receipt, draftId));
}
async function viewOriginal(item) {
  if (!archiveEnabled.value || !item?.draftId) return;
  const generation = ocrGeneration;
  ocrError.value = '';
  try {
    const blob = await request(`${documentPath(item.draftId, item.id)}/original`, { raw: true });
    if (generation !== ocrGeneration || !['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) return;
    closeOriginal();
    originalImage.value = URL.createObjectURL(blob);
  } catch (e) { if (generation === ocrGeneration) ocrError.value = e.message; }
}
function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败。'));
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.readAsDataURL(file);
  });
}
function queueImages(files) {
  if (!ocrEnabled.value || ocrBusy.value || busy.value) return;
  if (archiveEnabled.value && (detail.value || uncertain.value)) return;
  ocrError.value = '';
  for (const file of files || []) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
      ocrError.value = '请选择不超过 10MB 的 JPG、PNG 或 WEBP 图片。';
      continue;
    }
    if (pendingImages.value.length >= 8) { ocrError.value = '一次最多发送 8 张证件。'; break; }
    if (!pendingImages.value.some((row) => row.file.name === file.name && row.file.size === file.size
      && row.file.lastModified === file.lastModified)) pendingImages.value.push({ id: uid(), file });
  }
  if (pendingImages.value.length) void nextTick(() => ocrComposer.value?.focus());
}
function pickedImages(event) {
  queueImages(event.target.files);
  event.target.value = '';
}
async function recognizeFiles() {
  if (!pendingImages.value.length || !ocrEnabled.value || ocrBusy.value || busy.value) return;
  if (archiveEnabled.value) {
    if (detail.value || uncertain.value || !organizationId.value) return;
    if (!draft.value || draftDirty.value) {
      ocrError.value = '请先保存资料，再发送证件。';
      return;
    }
  }
  const generation = ocrGeneration;
  const files = pendingImages.value.splice(0);
  const errors = [];
  ocrBusy.value = true;
  ocrError.value = '';
  try {
    for (const [index, { id, file }] of files.entries()) {
      try {
        const imageBase64 = await readFile(file);
        if (generation !== ocrGeneration) return;
        const body = { imageBase64, mimeType: file.type, documentType: 'AUTO' };
        const draftId = archiveEnabled.value ? draft.value.id : null;
        if (draftId) {
          reviewed.value = false;
          const result = await post(documentPath(draftId, id),
            { ...body, expectedVersion: draft.value.version }, { timeout: 175000 });
          if (generation !== ocrGeneration) return;
          appendCandidate(id, file.name, result.receipt, draftId);
          if (result.draftVersion === draft.value.version + 1) draft.value.version = result.draftVersion;
          const saved = await get(`${base}/drafts/${encodeURIComponent(draftId)}`, { cacheTtl: 0 });
          if (generation !== ocrGeneration) return;
          if (saved.attemptId || draftSignature(saved.mode, saved.fields) !== draft.value.signature)
            throw new Error('资料已由其他操作更新。请重新打开草稿核对。');
          draft.value.version = saved.version;
        } else if (!personal.value && !archiveEnabled.value) {
          const result = await post('/shared220/ocr', body, { timeout: 125000 });
          if (generation !== ocrGeneration) return;
          appendCandidate(id, file.name, result);
        } else throw new Error('请先保存本人草稿，再发送证件。');
      } catch (e) {
        if (generation !== ocrGeneration) return;
        errors.push(`${file.name}：${e.message || '识别请求未完成'}`);
        if (archiveEnabled.value) {
          pendingImages.value.push(...files.slice(index));
          break;
        }
        if (e.status === 401 || e.status === 403) {
          pendingImages.value.push(...files.slice(index + 1));
          break;
        }
      }
    }
  } finally {
    if (generation === ocrGeneration) { ocrBusy.value = false; ocrError.value = errors.join('；'); }
  }
}
function adoptOcr(row) {
  if (enabled.value && !detail.value && !busy.value && !ocrBusy.value && row?.key && row.value) form.value[row.key] = row.value;
}
function adoptAttempt(value) {
  detail.value=value;
  if (coverageAttempt.value?.id !== value?.id || value?.status !== 'WAITING_WEB_COVERAGE'
      || Number(value.version) !== coverageAttempt.value?.body.expectedVersion) coverageAttempt.value = null;
  if(['COMPULSORY','THIRD_PARTY','FULL'].includes(value?.mode)) form.value.mode=value.mode;
  choices.value={};
}
function markerName() {
  const actor = props.user?.userId || props.user?.username || 'tenant-user';
  const prefix = personal.value ? 'tk-personal-web-quote' : 'tk-web-quote';
  return `${prefix}:${props.user?.tenant?.id || 'tenant'}:${actor}:${organizationId.value}`;
}
function readMarker() {
  const raw = sessionStorage.getItem(markerName());
  if (!raw) return null;
  try {
    const marker = JSON.parse(raw);
    return typeof marker?.key === 'string' ? marker : null;
  } catch { return null; }
}
async function fingerprint(body) {
  if (!globalThis.crypto?.subtle) return null;
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}
async function recoverMarker() {
  if (!organizationId.value) return;
  const marker = readMarker();
  if (!marker) return;
  const key=marker.key;
  try {
    const value = await get(`${base}/idempotency/${encodeURIComponent(key)}`, { cacheTtl: 0 });
    adoptAttempt(value);
    sessionStorage.removeItem(markerName());
    await loadOrganizationDataWithoutDetail();
  } catch (e) {
    if (e.status === 404) uncertain.value = { key, body: null, fingerprint: marker.fingerprint || null };
    else { uncertain.value = { key, body: null, fingerprint: marker.fingerprint || null }; error.value = `原请求编号尚未核实：${e.message}。不要创建新编号。`; }
  }
}
async function loadOrganizations() {
  if (!enabled.value) return;
  busy.value = true; error.value = '';
  try {
    const result = await get(`${base}/organizations`, { cacheTtl: 0 });
    if (!Array.isArray(result)) throw new Error('220 返回的工作台列表格式不兼容。');
    if (personal.value) {
      if (result.length !== 1 || typeof result[0]?.id !== 'string' || !result[0].id.trim()) {
        organizations.value = [];
        organizationId.value = '';
        throw new Error('当前账号没有唯一可用的个人工作台，未加载报价资料。');
      }
      organizations.value = [{ id: result[0].id }];
    } else {
      organizations.value = result.filter((row) => row && typeof row.id === 'string' && typeof row.name === 'string');
    }
    if (!organizations.value.some((row) => row.id === organizationId.value))
      organizationId.value = organizations.value[0]?.id || '';
  } catch (e) {
    if (personal.value) { organizations.value = []; organizationId.value = ''; }
    error.value = e.message;
  }
  finally { busy.value = false; }
}
async function loadOrganizationData() {
  if (loadedOrganizationId !== organizationId.value) {
    clearQuoteState();
    accountId.value = '';
    accounts.value = [];
    attempts.value = [];
    drafts.value = [];
    loadedOrganizationId = organizationId.value;
  }
  if (!enabled.value || !organizationId.value) return;
  busy.value = true; error.value = '';
  try {
    const query = `?organizationId=${encodeURIComponent(organizationId.value)}`;
    const [accountRows, attemptRows, draftRows] = await Promise.all([
      get(`${base}/accounts${query}`, { cacheTtl: 0 }),
      get(`${base}${query}`, { cacheTtl: 0 }),
      get(`${base}/drafts${query}`, { cacheTtl: 0 }),
    ]);
    if (![accountRows, attemptRows, draftRows].every(Array.isArray)) throw new Error('220 返回的报价工作台数据格式不兼容。');
    accounts.value = accountRows.filter((row) => row && typeof row.id === 'string' && row.id.trim() &&
      (!personal.value || (typeof row.accountCode === 'string' && row.accountCode.trim())));
    attempts.value = attemptRows.filter((row) => row && typeof row.id === 'string');
    drafts.value = draftRows.filter((row) => row && typeof row.id === 'string');
    if (!accounts.value.some((row) => row.id === accountId.value)) accountId.value = accounts.value[0]?.id || '';
    if (!detail.value && !uncertain.value) await recoverMarker();
  } catch (e) {
    if (personal.value) { accounts.value = []; accountId.value = ''; attempts.value = []; drafts.value = []; }
    error.value = e.message;
  }
  finally { busy.value = false; }
}
async function refreshAttempt(id) {
  if (!enabled.value || !id || busy.value) return;
  busy.value = true; error.value = '';
  try {
    const value = await get(`${base}/${encodeURIComponent(id)}`, { cacheTtl: 0 });
    if (!value || value.id !== id || typeof value.status !== 'string') throw new Error('220 返回的报价状态不兼容。');
    if (archiveEnabled.value && detail.value?.id !== id) clearOcr();
    adoptAttempt(value);
    if (value.draftId) await loadEvidence(value.draftId);
    choices.value = {};
    await loadOrganizationDataWithoutDetail();
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
}
async function loadOrganizationDataWithoutDetail() {
  if (!organizationId.value) return;
  const query = `?organizationId=${encodeURIComponent(organizationId.value)}`;
  const rows = await get(`${base}${query}`, { cacheTtl: 0 });
  if (Array.isArray(rows)) attempts.value = rows.filter((row) => row && typeof row.id === 'string');
}
function fieldsSnapshot() {
  const allowed = [
    'name', 'idNumber', 'licenseNo', 'vin', 'engineNo', 'modelName', 'registrationDate',
    'issueDate', 'seatCount', 'ownerName', 'idName', 'ownerIdNumber', 'applicantName',
    'applicantIdNumber', 'applicantAddress', 'certificateAddress', 'useNature', 'address', 'phone', 'email',
  ];
  return Object.fromEntries(allowed.map((key) => [key, String(form.value[key] || '').trim()]).filter(([, value]) => value));
}
function draftSignature(mode, fields) {
  return JSON.stringify([mode, Object.entries(fields).sort(([left], [right]) => left.localeCompare(right))]);
}
const draftDirty = computed(() => !!draft.value
  && draft.value.signature !== draftSignature(form.value.mode, fieldsSnapshot()));
function acceptDraft(value, id) {
  if (value?.id !== id || value.organizationId !== organizationId.value || !Number.isInteger(value.version)
      || value.version < 1 || !['FULL', 'THIRD_PARTY', 'COMPULSORY'].includes(value.mode)
      || !value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields))
    throw new Error('220 返回的草稿格式不兼容。');
  const formData = emptyForm();
  for (const key of Object.keys(formData)) if (key !== 'mode' && typeof value.fields[key] === 'string') {
    formData[key] = value.fields[key];
  }
  formData.mode = value.mode;
  form.value = formData;
  draft.value = { id, version: value.version, signature: draftSignature(value.mode, fieldsSnapshot()) };
}
async function loadDraft(id) {
  if (!enabled.value || detail.value || busy.value || ocrBusy.value) return;
  if (!uncertain.value && (draftDirty.value || (!draft.value && Object.keys(fieldsSnapshot()).length))
      && !confirm('当前修改尚未保存，确定打开另一份已保存资料？')) return;
  busy.value = true; error.value = ''; draftMessage.value = '';
  reviewed.value = false;
  try {
    const value = await get(`${base}/drafts/${encodeURIComponent(id)}`, { cacheTtl: 0 });
    if (value?.attemptId) {
      const receipt = await get(`${base}/${encodeURIComponent(value.attemptId)}`, { cacheTtl: 0 });
      adoptAttempt(receipt);
      await loadEvidence(id);
      return;
    }
    clearOcr();
    acceptDraft(value, id);
    await loadEvidence(id);
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
}
async function saveDraft() {
  if (!enabled.value || !organizationId.value || detail.value || busy.value || ocrBusy.value || uncertain.value) return;
  const id = draft.value?.id || uid();
  if (!draft.value) draft.value = { id, version: 0, signature: null };
  const body = { organizationId: organizationId.value, mode: form.value.mode,
    fields: fieldsSnapshot(), expectedVersion: draft.value.version };
  busy.value = true; error.value = ''; draftMessage.value = '';
  try {
    acceptDraft(await post(`${base}/drafts/${encodeURIComponent(id)}`, body), id);
    draftMessage.value = `资料已保存（版本 ${draft.value.version}）`;
    drafts.value = [draft.value, ...drafts.value.filter((row) => row.id !== id)];
    return true;
  } catch (e) { error.value = e.status === 409 ? '草稿版本已变化，请重新打开草稿核对。' : e.message; }
  finally { busy.value = false; }
  return false;
}
function requestBody(idempotencyKey) {
  return {
    organizationId: organizationId.value,
    accountId: accountId.value,
    idempotencyKey,
    mode: form.value.mode,
    fields: fieldsSnapshot(),
    confirmed: true,
    confirmSupplierOriginalOrder: true,
    expectedVehicleRevision: draft.value?.version ?? 0,
    ...(draft.value ? { draftId: draft.value.id } : {}),
  };
}
function eligibleToStart() {
  const fields = fieldsSnapshot();
  return enabled.value && organizationId.value && accountId.value && (fields.licenseNo || fields.vin)
    && (!personal.value || (reviewed.value && draft.value?.id && draft.value.version > 0))
    && !detail.value && !busy.value && !uncertain.value && !draftDirty.value && !ocrBusy.value;
}
async function saveAndPrepare() {
  if (personal.value && !reviewed.value) return;
  if (await saveDraft()) await beginPreparation();
}
async function resolveUnknown(idempotencyKey) {
  try {
    const value = await get(`${base}/idempotency/${encodeURIComponent(idempotencyKey)}`, { cacheTtl: 0 });
    adoptAttempt(value);
    if(readMarker()?.key===idempotencyKey) sessionStorage.removeItem(markerName());
    uncertain.value = null;
    await loadOrganizationDataWithoutDetail();
    return true;
  } catch (e) {
    if (e.status === 404) return false;
    throw e;
  }
}
async function beginPreparation(reuseKey = null) {
  if (!enabled.value || busy.value) return;
  if (personal.value && reuseKey) {
    if (reuseKey !== uncertain.value?.key) return;
    busy.value = true; error.value = '';
    try {
      if (!(await resolveUnknown(reuseKey))) error.value = '原请求结果尚未核实，请稍后再查询，未重新提交。';
    } catch (e) { error.value = e.message; }
    finally { busy.value = false; }
    return;
  }
  if (!eligibleToStart() && !reuseKey) return;
  if (!reuseKey && !confirm('将向泰康创建本笔保司原单并读取本车目录，可能发生外部写入；此步不计算保费、不核保、不支付或出单。请确认资料与账号后继续。')) return;
  const key = reuseKey || uid();
  busy.value = true; error.value = '';
  const frozenBody = uncertain.value?.body || requestBody(key);
  const fingerprintValue=await fingerprint(frozenBody);
  if(reuseKey && uncertain.value?.fingerprint && fingerprintValue!==uncertain.value.fingerprint) {
    busy.value=false;
    error.value='当前表单与原请求资料不一致，不能复用该幂等编号。请先按原编号查询记录。';
    return;
  }
  if(reuseKey && !uncertain.value?.body && !uncertain.value?.fingerprint) {
    busy.value=false;
    error.value='原请求资料无法在本机校验，当前只允许查询原编号；请勿重建准备请求。';
    return;
  }
  sessionStorage.setItem(markerName(), JSON.stringify({key,fingerprint:fingerprintValue}));
  try {
    const value = await post(base, frozenBody, { timeout: 90000 });
    adoptAttempt(value);
    if(readMarker()?.key===key) sessionStorage.removeItem(markerName());
    uncertain.value = null;
    choices.value = {};
    await loadOrganizationDataWithoutDetail();
  } catch (e) {
    try {
      const found = await resolveUnknown(key);
      if (!found) uncertain.value = { key, body: frozenBody, fingerprint: fingerprintValue };
      error.value = found
        ? '原请求已有记录，已按原编号恢复状态。'
        : personal.value ? '未收到确定回执，请按原编号查询，不要重复提交。'
          : '未收到确定回执。系统保留原请求编号；可按同一编号继续查询或重试，不能新建编号重发。';
    } catch (queryError) {
      uncertain.value = { key, body: frozenBody, fingerprint: fingerprintValue };
      error.value = `请求结果待核实：${queryError.message}。请只使用原编号继续，不要新建另一笔。`;
    }
  } finally { busy.value = false; }
}
function coverageChanges() {
  const rows = Array.isArray(detail.value?.coverageOptions) ? detail.value.coverageOptions : [];
  const lines = ['动作:/model', '险种为:'];
  if (form.value.mode === 'COMPULSORY') {
    lines.push('交强险:是');
    return lines.join('\n');
  }
  const loss = rows.find((row) => ['101', '201'].includes(String(row.kindCode || '')));
  if (loss) lines.push(`${loss.kindCName}: ${form.value.mode === 'FULL' ? '是' : '否'}`);
  for (const item of coverRows.value) {
    const picked = choices.value[item.code];
    if (picked === undefined || picked === '') throw new Error(`请明确选择「${item.name}」。`);
    const option = item.options.find((row) => row.amountCname === picked);
    if (!option) throw new Error(`「${item.name}」选项已变化，请刷新目录。`);
    const label = item.code.startsWith('deductible-') ? '车损免赔额' : item.name;
    lines.push(`${label}: ${picked}`);
  }
  return lines.join('\n');
}
async function submitCoverage() {
  if (!enabled.value || !detail.value || detail.value.status !== 'WAITING_WEB_COVERAGE' || busy.value) return;
  let changes;
  try { changes = coverageChanges(); }
  catch (e) { error.value = e.message; return; }
  if (!confirm('请确认逐项选择的是本车、当前泰康原单返回的险种与保额。确认后将提交一次纯报价计算；不会核保、支付或出单。')) return;
  busy.value = true; error.value = '';
  try {
    const id = detail.value.id;
    const body = {
      idempotencyKey: coverageAttempt.value?.id === id ? coverageAttempt.value.body.idempotencyKey : uid(),
      changes,
      confirmed: true,
      expectedVersion: Number(detail.value.version),
    };
    if (coverageAttempt.value && (coverageAttempt.value.body.changes !== changes
        || coverageAttempt.value.body.expectedVersion !== body.expectedVersion)) {
      error.value = '原方案回执待确认。请先查询原编号；未核实前不能更换本次提交的方案。';
      return;
    }
    coverageAttempt.value = { id, body };
    adoptAttempt(await post(`${base}/${encodeURIComponent(id)}/coverage`, body, { timeout: 90000 }));
    choices.value = {};
    await loadOrganizationDataWithoutDetail();
  } catch (e) {
    error.value = `${e.message}。未自动重发；请刷新并按原编号查看状态。`;
  } finally { busy.value = false; }
}
function showAttempt(row) { return refreshAttempt(row.id); }
function newIndependentAttempt() {
  if (!detail.value || busy.value || uncertain.value) return;
  if (!confirm('将新建一笔独立泰康报价；当前原单与报价记录保持只读，不复制或修改旧资料。请重新核对方案和资料。')) return;
  clearQuoteState();
}
watch(organizationId, loadOrganizationData);
watch([accountId, () => draftSignature(form.value.mode, fieldsSnapshot())], () => {
  reviewed.value = false;
}, { flush: 'sync' });
watch(() => form.value.mode, () => { choices.value = {}; });
watch(() => [props.user?.userId, props.user?.tenant?.id, ocrEnabled.value], clearOcr, { flush: 'sync' });
onBeforeUnmount(clearOcr);
onMounted(loadOrganizations);
</script>

<template>
  <section class="shared-quote-page">
    <header class="page-heading">
      <div><h1>{{ enabled ? '泰康普通车报价' : ocrEnabled ? '证件识别' : 'AI辅助建议' }}</h1></div>
      <button v-if="enabled" class="button" :disabled="busy" @click="loadOrganizations"><Icon name="refresh" :size="17" />刷新</button>
    </header>
    <section v-if="assistantEnabled" class="card assistant-card">
      <div class="detail-actions"><h2>AI辅助建议</h2><span class="muted">只提供流程提示，不读取客户资料</span></div>
      <div class="assistant-controls">
        <label>车辆类型<select v-model="vehicleType"><option value="CAR">普通车</option><option value="TRUCK">货车</option><option value="MOTORCYCLE">摩托车</option></select></label>
        <label>当前场景<select v-model="assistantTopic"><option value="MATERIALS">资料核对</option><option value="COVERAGE">险种选择</option><option value="STATUS">报价状态</option></select></label>
        <button class="button" type="button" :disabled="assistantBusy" @click="askAssistant">{{ assistantBusy ? '分析中…' : '获取建议' }}</button>
      </div>
      <div v-if="assistantError" class="notice error">{{ assistantError }}</div>
      <div v-if="assistantResult" class="notice" role="status"><ul><li v-for="item in assistantResult.checks" :key="item">{{ item }}</li></ul><small>{{ assistantResult.notice }}</small></div>
    </section>

    <section v-if="ocrEnabled" class="card shared-quote-form">
      <h2 v-if="enabled">证件识别</h2>
      <div v-if="!archiveEnabled || !detail" ref="ocrComposer" class="ocr-upload" tabindex="-1" @dragover.prevent
        @drop.prevent="queueImages($event.dataTransfer?.files)"
        @keydown.self="submitComposerOnEnter($event, recognizeFiles)">
        <label class="upload-box">
          <Icon name="upload" :size="20" />
          <span>{{ ocrBusy ? '正在识别图片…' : '拖入或选择多张证件图片' }}</span>
          <small>{{ archiveEnabled ? '先保存资料，再发送图片。原图和识别结果会保存在本笔草稿。' : '支持 JPG、PNG、WEBP，每张不超过 10MB' }}</small>
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple :disabled="ocrBusy || busy" @change="pickedImages" />
        </label>
        <div v-for="row in pendingImages" :key="row.id" class="pending-image">
          <span>{{ row.file.name }}</span>
          <button type="button" class="button small" @click="pendingImages = pendingImages.filter(item => item.id !== row.id)">移除</button>
        </div>
        <button type="button" class="button primary" :disabled="!pendingImages.length || ocrBusy || busy" @click="recognizeFiles">
          {{ pendingImages.length ? `发送并识别（${pendingImages.length} 张，Enter）` : '发送并识别' }}
        </button>
      </div>
      <div v-if="ocrError" class="notice error" role="alert">{{ ocrError }}</div>
      <div v-if="ocrCandidates.length" class="ocr-candidates">
        <h3>识别结果，请对照原件核对</h3>
        <div v-for="item in ocrCandidates" :key="item.id">
          <b>{{ item.fileName }}</b> · {{ item.message || '请人工核对' }}
          <button v-if="item.draftId" class="button small" type="button" @click="viewOriginal(item)">查看原图</button>
        </div>
        <div v-for="row in ocrRows" :key="row.id" class="ocr-candidate-row">
          <span><b>{{ row.label }}</b><small>{{ row.fileName }}</small></span>
          <code>{{ row.value || '需人工补录' }}</code>
          <button v-if="enabled && !detail" type="button" class="button small" :disabled="!row.value || busy || ocrBusy" @click="adoptOcr(row)">采用</button>
        </div>
      </div>
    </section>
    <div v-if="!quoteOnlyAvailable" class="notice amber">
      {{ ocrEnabled ? '识别结果仅在本页展示，不会保存资料或发起报价。' : '网页报价尚未开放。' }}
    </div>
    <template v-if="enabled">
      <div v-if="error" class="notice" :class="uncertain ? 'amber' : 'error'" role="alert">{{ error }}</div>
      <div class="card shared-quote-controls" :class="{ personal }">
        <label v-if="!personal">授权组织<select v-model="organizationId" :disabled="busy || !organizations.length"><option v-for="org in organizations" :key="org.id" :value="org.id">{{ org.name }}</option></select></label>
        <label>泰康报价账号<select v-model="accountId" :disabled="busy || !accounts.length || (personal && !!detail)"><option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.accountCode }} · {{ account.loginStatus || account.configurationState }}</option></select></label>
        <button type="button" class="button" :disabled="busy || !organizationId" @click="loadOrganizationData">刷新账号与记录</button>
      </div>
      <p v-if="personal && organizationId && !busy && !accounts.length && !error" class="notice amber">当前没有获授权的报价账号，请联系管理员。</p>

      <div v-if="uncertain" class="notice amber">
        <b>原请求结果待核实</b>
        <p v-if="personal">仅查询原请求，不会重新提交。</p>
        <p v-else>继续操作仍使用原资料和幂等编号；刷新查询没有结果时，重复该原请求只可能恢复同一笔或首次创建原单。</p>
        <button class="button" :disabled="busy" @click="beginPreparation(uncertain.key)">{{ personal ? '查询原请求' : '使用原编号继续查询 / 提交' }}</button>
      </div>

      <div class="shared-quote-grid">
        <section v-if="!detail" class="card shared-quote-form">
          <h2>新建泰康报价</h2>
          <p v-if="!ocrEnabled" class="muted">证件识别网关尚未接通，可以手工录入。</p>
          <fieldset class="field-grid" :disabled="busy || ocrBusy">
            <label>方案<select v-model="form.mode" :disabled="busy || !!detail"><option value="COMPULSORY">交强险</option><option value="THIRD_PARTY">交三</option><option value="FULL">全险</option></select></label>
            <label>车牌<input v-model="form.licenseNo" maxlength="30" autocomplete="off" /></label>
            <label>车架号<input v-model="form.vin" maxlength="40" autocomplete="off" /></label>
            <label>发动机号<input v-model="form.engineNo" maxlength="40" autocomplete="off" /></label>
            <label>车主姓名<input v-model="form.ownerName" maxlength="100" autocomplete="off" /></label>
            <label>身份证号<input v-model="form.idNumber" maxlength="30" autocomplete="off" /></label>
            <label>品牌型号<input v-model="form.modelName" maxlength="100" autocomplete="off" /></label>
            <label>初登日期<input v-model="form.registrationDate" type="date" /></label>
            <label>发证日期<input v-model="form.issueDate" type="date" /></label>
            <label>座位数<input v-model="form.seatCount" inputmode="numeric" maxlength="3" /></label>
            <label>使用性质<input v-model="form.useNature" maxlength="40" /></label>
            <label>联系电话<input v-model="form.phone" maxlength="30" autocomplete="off" /></label>
          </fieldset>
          <label v-if="personal" class="personal-check">
            <input v-model="reviewed" type="checkbox" :disabled="busy || ocrBusy || !!uncertain || !accountId" />
            我已核对车辆、证件资料、报价账号和方案
          </label>
          <div class="detail-actions">
            <button class="button" type="button" :disabled="busy || ocrBusy || !!uncertain || !organizationId" @click="saveDraft">保存资料</button>
            <button class="button" type="button" :disabled="busy || ocrBusy || !!uncertain || (personal && !reviewed) || !(form.licenseNo.trim() || form.vin.trim())" @click="saveAndPrepare">保存并重新报价</button>
            <button class="button primary" type="button" :disabled="!eligibleToStart()" @click="beginPreparation()">{{ busy ? '处理中…' : '开始报价准备（会创建保司原单）' }}</button>
          </div>
          <p v-if="draftDirty" class="muted">请先保存当前修改，再确认报价准备。</p>
          <p v-else-if="draftMessage" class="muted" role="status">{{ draftMessage }}</p>
        </section>

        <section class="card shared-attempts">
          <header><h2>{{ personal ? '我的泰康报价' : '本组织网页报价记录' }}</h2><button class="button small" :disabled="busy || !organizationId" @click="loadOrganizationData">刷新</button></header>
          <p v-if="!attempts.length" class="muted">{{ personal ? '暂无个人报价记录。' : '当前组织暂无网页报价记录。' }}</p>
          <button v-for="row in attempts" :key="row.id" class="attempt-row" :class="{ selected: detail?.id === row.id }" :disabled="busy" @click="showAttempt(row)">
            <span><b>{{ statusText[row.status] || row.status }}</b><small>{{ row.id }}</small></span><Icon name="chevron" :size="16" />
          </button>
          <h3 v-if="!detail && drafts.length">已保存资料</h3>
          <button v-for="row in detail ? [] : drafts" :key="row.id" class="attempt-row" :disabled="busy || ocrBusy" @click="loadDraft(row.id)">
            <span><b>草稿 · 版本 {{ row.version }}</b><small>{{ row.id }}</small></span><Icon name="chevron" :size="16" />
          </button>
        </section>
      </div>

      <section v-if="detail" class="card attempt-detail">
        <header><div><h2>{{ statusText[detail.status] || detail.status }}</h2><p>平台报价编号：{{ detail.id }} · 资料版本 {{ detail.quoteRevision || '—' }}</p></div>
          <div class="detail-actions">
            <button class="button" :disabled="busy" @click="refreshAttempt(detail.id)"><Icon name="refresh" :size="16" />查询此编号状态</button>
            <button class="button" :disabled="busy || !!uncertain" @click="newIndependentAttempt">新建独立报价</button>
          </div></header>
        <div v-if="detail.outcomeCode" class="notice amber">处理状态码：{{ detail.outcomeCode }}。结果未知时不要使用新编号重复提交。</div>
        <div v-if="detail.status === 'WAITING_WEB_COVERAGE'" class="coverage-pick">
          <h3>本车目录选择</h3><p>所有显示选项来自本笔泰康原单目录。每项需人工选择；保司“当前选择”不作为默认值。</p>
          <div v-if="form.mode === 'COMPULSORY'">仅交强险方案，无商业险选择项。</div>
          <label v-for="item in coverRows" :key="item.code">{{ item.name }}
            <select v-model="choices[item.code]" :disabled="busy"><option value="">请选择</option><option v-for="option in item.options" :key="option.amountCname" :value="option.amountCname">{{ option.amountCname }}</option></select>
          </label>
          <button class="button primary" :disabled="busy" @click="submitCoverage">确认目录并提交泰康报价</button>
        </div>
        <div v-if="detail.status === 'QUOTED'" class="quote-result">
          <div><span>保司总保费</span><strong>¥ {{ detail.totalPremium || '—' }}</strong></div>
          <p>泰康报价编号：{{ detail.insurerQuoteReference || '—' }}</p>
          <p v-if="detail.businessScore">泰康评分：{{ detail.businessScore }}</p>
          <div v-if="quoteAmountRows.length" class="returned-amounts"><span v-for="(row,index) in quoteAmountRows" :key="row.kindCode || row.name || index">{{ row.kindCName || row.name || row.kindCode }}：{{ row.amountCname || row.amount || row.premium || '—' }}</span></div>
        </div>
        <div v-if="detail.ocrFields" class="notice amber"><b>需要人工核对资料</b><pre>{{ JSON.stringify(detail.ocrFields, null, 2) }}</pre><p>{{ detail.userNote }}</p></div>
        <div v-if="['PREPARING','QUOTING','OUTCOME_UNKNOWN'].includes(detail.status)" class="notice amber">此编号正在处理或回执待核实。请刷新本编号状态；系统不会自动重发。</div>
      </section>
    </template>
    <Modal v-if="originalImage" title="证件原图" wide @close="closeOriginal">
      <img :src="originalImage" alt="证件原图" style="display:block;max-width:100%;margin:auto" />
    </Modal>
  </section>
</template>

<style scoped>
.field-grid{border:0;margin:0;padding:0}
.personal-check{display:flex;gap:8px;align-items:center;font-weight:600;line-height:1.5}
.personal-check input{width:18px;height:18px;flex-shrink:0;accent-color:var(--primary)}
@media(min-width:641px){.shared-quote-controls.personal{grid-template-columns:minmax(0,1fr) auto}}
.shared-quote-page{display:grid;gap:18px;min-width:0}.shared-quote-controls,.shared-quote-controls label,.shared-quote-form,.shared-attempts,.attempt-detail{display:grid;gap:14px}.shared-quote-controls{grid-template-columns:1fr 1fr auto;align-items:end;padding:18px}.shared-quote-controls label,.field-grid label,.coverage-pick label{display:grid;gap:7px;font-weight:600}.shared-quote-grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(280px,1fr);gap:18px;align-items:start}.shared-quote-form,.shared-attempts,.attempt-detail{padding:20px}.shared-quote-form h2,.shared-attempts h2,.attempt-detail h2{margin:0;font-size:20px}.field-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.field-grid input,.field-grid select,.shared-quote-controls select,.coverage-pick select{width:100%;min-height:42px;border:1px solid var(--line);border-radius:9px;padding:8px 10px;font:inherit;background:#fff;color:inherit}.shared-attempts header,.attempt-detail header,.detail-actions{display:flex;justify-content:space-between;align-items:center;gap:12px}.attempt-row{display:flex;justify-content:space-between;align-items:center;text-align:left;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fff;color:inherit;cursor:pointer}.attempt-row.selected{border-color:var(--primary);background:#f5f7ff}.attempt-row span{display:grid;gap:5px}.attempt-row small{color:var(--muted);font-size:12px;overflow-wrap:anywhere}.coverage-pick{display:grid;gap:12px}.coverage-pick label{grid-template-columns:minmax(160px,1fr) minmax(180px,1fr);align-items:center}.quote-result{display:grid;gap:10px}.quote-result>div:first-child{display:flex;justify-content:space-between;align-items:center;padding:18px;background:#f4f7ff;border-radius:12px}.quote-result strong{font-size:28px;color:#244aa5}.returned-amounts{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px}.returned-amounts span{padding:10px;background:#f7f8fa;border-radius:8px}.attempt-detail pre{white-space:pre-wrap;overflow-wrap:anywhere}.muted,.attempt-detail p{color:var(--muted)}@media(max-width:900px){.shared-quote-grid{grid-template-columns:1fr}}@media(max-width:640px){.shared-quote-controls{grid-template-columns:1fr}.field-grid{grid-template-columns:1fr}.coverage-pick label{grid-template-columns:1fr}.attempt-detail header,.detail-actions{align-items:flex-start;flex-direction:column}}
.ocr-upload{display:grid;gap:10px}.upload-box{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;align-items:center;padding:16px;border:1px dashed var(--primary);border-radius:12px;background:#f7f9ff;cursor:pointer}.upload-box span{font-weight:700}.upload-box small{grid-column:2;color:var(--muted)}.upload-box input{position:absolute;width:1px;height:1px;opacity:0}.ocr-candidates{display:grid;gap:8px;padding:14px;border-radius:12px;background:#fbfbfc;border:1px solid var(--line)}.ocr-candidates h3{margin:0;font-size:16px}.ocr-candidate-row{display:grid;grid-template-columns:minmax(140px,1fr) minmax(120px,1.4fr) auto;gap:10px;align-items:center}.ocr-candidate-row span{display:grid;gap:3px}.ocr-candidate-row small{color:var(--muted);font-size:12px}.ocr-candidate-row code{overflow-wrap:anywhere;font:inherit;color:#243b78}
.pending-image{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 0}
.pending-image span{overflow-wrap:anywhere}
.ocr-upload:focus-visible{outline:2px solid var(--primary);outline-offset:4px;border-radius:12px}
@media(max-width:640px){.ocr-candidate-row{grid-template-columns:minmax(0,1fr) auto}.ocr-candidate-row code{grid-column:1}.ocr-candidate-row button{grid-column:2;grid-row:2}}
.assistant-card{display:grid;gap:14px}.assistant-card h2{margin:0}.assistant-controls{display:flex;gap:12px;align-items:end;flex-wrap:wrap}.assistant-controls label{display:grid;gap:6px;font-weight:600}.assistant-controls select{min-height:38px;border:1px solid var(--line);border-radius:9px;padding:8px 10px;font:inherit;background:#fff}.assistant-card ul{margin:0;padding-left:20px;display:grid;gap:6px}.assistant-card small{color:var(--muted)}
</style>
