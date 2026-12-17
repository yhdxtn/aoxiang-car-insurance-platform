<script setup>
import * as attachmentApi from '../api.js';
import { attachAndRecognize, uploadAttachment } from '../../../shared/attachment-upload.mjs';
import { sendAttachmentBatch } from '../../../shared/attachment-batch.mjs';
import { submitComposerOnEnter } from '../../../shared/quote-composer.mjs';
import { candidateLabel, chooseOcr, ocrLabels, reviewOcr } from '../../../shared/ocr-draft.mjs';
import { createOcrRecovery, hasPendingOcr, mergeRecovered } from '../../../shared/ocr-recovery.mjs';
import { createVehicleReview } from '../../../shared/vehicle-review.mjs';
import '../../../shared/ocr-draft.css';
import {
  checkOriginalResult,
  reconcileAttempt,
  submitReviewedQuote,
} from '../../../shared/quote-attempt.mjs';
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { get, post, put, uid } from '../api.js';
import {
  buildQuoteInput,
  catalogOffChoice,
  catalogRowKind,
  catalogRowOptions,
  coverageDetails,
  date,
  maySaveAndRequote,
  modelResolutionAllowed,
  money,
  preparedCatalogInput,
  rememberModelResolution,
  savedRequoteContextMatches,
  statusName,
  vehicleTypes,
} from '../domain.js';
import Icon from '../components/Icon.vue';
import StatusBadge from '../components/StatusBadge.vue';
import EmptyState from '../components/EmptyState.vue';
import QuoteImage from '../components/QuoteImage.vue';

const props = defineProps({ user: Object, mode: String, notify: Function });
const emit = defineEmits(['navigate']);
const sessions = ref([]);
const selectedId = ref('');
const selected = ref(null);
const messages = ref([]);
const loading = ref(false);
const listLoading = ref(false);
const working = ref(false);
const uploading = ref(false);
const uploadStatus = ref(null);
const sending = ref(false);
const dragActive = ref(false);
const pendingFiles = ref([]);
const text = ref('');
const newVehicleType = ref('CAR');
const fileInput = ref(null);
const messagePanel = ref(null);
const vehicleForm = ref(null);
const vehicleFormEl = ref(null);
const ocrConflicts = ref({});
const restoring = ref(false),
  restoredReview = ref([]),
  vehicleStale = ref(false);
const touchedVehicleFields = new Set();
const recognition = ref(null);
const carriers = ref([]);
const preparation = ref({ status: 'UNVERIFIED' });
const preparationLoading = ref(false);
const preparing = ref(false);
const catalogChoices = ref({});
const selectedModelCode = ref('');
const order = ref(null);
const initialQuoteForm = () => ({
  platformCode: '',
  plan: 'STANDARD',
  thirdPartyAmount: '2000000',
  driverAmount: '10000',
  passengerAmount: '10000',
  medicalAmount: '200000',
});
const quoteForm = ref(initialQuoteForm());
const initialVehicle = () => ({
  plateNo: '',
  ownerName: '',
  phone: '',
  vin: '',
  engineNo: '',
  brandModel: '',
  registerDate: '',
  issueDate: '',
  idNumber: '',
  address: '',
  seatCount: '',
  useNature: '',
});
const editable = computed(
  () => !!selected.value && selected.value.status !== 'CLOSED' && !selected.value.orderId,
);
const quoteRows = computed(() => selected.value?.quotes || []);
const latestQuote = computed(() => quoteRows.value[0] || null);
const quotePending = computed(() =>
  quoteRows.value.some((q) => ['PROCESSING', 'OUTCOME_UNKNOWN'].includes(q.status)),
);
const supportedCarriers = computed(() => {
  const type = selected.value?.vehicleType;
  return carriers.value.filter((carrier) => {
    const capability = carrier.capabilities?.find((item) => item.vehicleType === type);
    return (
      carrier.enabled &&
      carrier.lifecycleStatus === 'ACTIVE' &&
      carrier.adapterStatus === 'READY' &&
      carrier.quoteReady &&
      capability?.status === 'READY'
    );
  });
});
const activeCarrier = computed(() =>
  supportedCarriers.value.find((item) => item.platformCode === quoteForm.value.platformCode),
);
const currentPreparation = computed(
  () =>
    preparation.value?.status === 'PREPARED' &&
    preparation.value?.id &&
    preparation.value?.sessionId === selectedId.value &&
    Number(preparation.value?.vehicleRevision) === Number(selected.value?.vehicleRevision),
);
const catalogRows = computed(() =>
  currentPreparation.value ? preparation.value.catalog?.coverages || [] : [],
);
const catalogDraft = computed(() =>
  currentPreparation.value
    ? preparedCatalogInput(quoteForm.value, preparation.value, catalogChoices.value)
    : null,
);
const canEditPlan = computed(
  () =>
    !!selected.value &&
    editable.value &&
    !quotePending.value &&
    !loading.value &&
    !uploading.value &&
    selected.value.vehicleType === 'CAR' &&
    (preparation.value.status === 'NOT_STARTED' || currentPreparation.value),
);
const canQuote = computed(() => {
  if (
    !canEditPlan.value ||
    preparationLoading.value ||
    vehicleForm.value ||
    recognition.value ||
    hasPendingOcr(selected.value)
  )
    return false;
  const requiredFields = [
    'plateNo',
    'ownerName',
    'vin',
    'registerDate',
    'issueDate',
    'engineNo',
    'brandModel',
    'useNature',
    'seatCount',
  ];
  if (props.mode !== 'demo') requiredFields.push('phone', 'idNumber', 'address');
  if (
    !requiredFields.every((field) => Boolean(selected.value.vehicle?.[field])) ||
    !supportedCarriers.value.some((item) => item.platformCode === quoteForm.value.platformCode)
  )
    return false;
  if (currentPreparation.value && quoteRows.value.length) return false;
  return (
    preparation.value.status === 'NOT_STARTED' ||
    (currentPreparation.value &&
      quoteForm.value.platformCode === 'TAIKANG' &&
      !catalogDraft.value?.error)
  );
});
const canStartPreparation = computed(
  () =>
    props.mode !== 'demo' &&
    canQuote.value &&
    selected.value?.vehicleType === 'CAR' &&
    quoteForm.value.platformCode === 'TAIKANG' &&
    !quoteRows.value.length &&
    preparation.value.status === 'NOT_STARTED',
);
const canResolveModel = computed(
  () =>
    props.mode !== 'demo' &&
    !working.value &&
    !preparationLoading.value &&
    modelResolutionAllowed(
      preparation.value,
      selectedId.value,
      selected.value?.vehicleRevision,
      selectedModelCode.value,
    ),
);
const activeQuoted = computed(
  () =>
    latestQuote.value?.status === 'QUOTED' &&
    latestQuote.value.validUntil &&
    new Date(latestQuote.value.validUntil).getTime() > Date.now(),
);
const canSaveAndRequote = computed(
  () => preparation.value.status === 'NOT_STARTED' && maySaveAndRequote(selected.value),
);
const ownerLabel = computed(() => selected.value?.vehicle?.ownerName || '待补客户资料');
const canRestore = computed(
  () =>
    editable.value && !quotePending.value && !vehicleStale.value && hasPendingOcr(selected.value),
);
const review = createVehicleReview({
  get,
  put,
  identity: () => ({ sid: selectedId.value, token: attachmentApi.session()?.token }),
  blocked: (value) => {
    vehicleStale.value = value;
  },
  tell: (message) => notify(message, 'error'),
});
const recovery = createOcrRecovery({
  get,
  context: () => ({
    sid: selectedId.value,
    token: attachmentApi.session()?.token,
    revision: selected.value?.vehicleRevision,
    formRevision: review.revision(),
    allowed: canRestore.value && !working.value && !uploading.value,
  }),
  busy: (value) => {
    restoring.value = value;
  },
  tell: (message) => notify(message, 'error'),
  apply(items) {
    openVehicleForm();
    const next = mergeRecovered(
      items,
      vehicleForm.value,
      selected.value.vehicle,
      ocrConflicts.value,
      touchedVehicleFields,
      restoredReview.value,
    );
    vehicleForm.value = next.fields;
    ocrConflicts.value = next.conflicts;
    restoredReview.value = next.reviewFields;
    review.remember(items);
    void focusVehicleForm();
    notify('已恢复识别草稿，请对照原件核对后保存；尚未提交报价。');
  },
});
onBeforeUnmount(() => {
  recovery.cancel();
  review.clear();
});

function notify(text, tone = 'success') {
  props.notify?.(text, tone);
}

async function loadList() {
  listLoading.value = true;
  try {
    const result = await get('/sessions?page=1&size=100');
    sessions.value = result.items || [];
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    listLoading.value = false;
  }
}

let preparationRead = 0;
async function loadPreparation(sid = selectedId.value) {
  if (!sid) return;
  const owner = attachmentApi.session()?.token;
  const read = ++preparationRead;
  preparationLoading.value = true;
  try {
    // The Java GET reads only its saved fact; it must not create a supplier order.
    const result = await get(`/sessions/${sid}/quote-preparations`);
    if (
      read !== preparationRead ||
      selectedId.value !== sid ||
      attachmentApi.session()?.token !== owner
    )
      return;
    if (
      preparation.value?.id !== result?.id ||
      Number(preparation.value?.vehicleRevision) !== Number(result?.vehicleRevision)
    ) {
      catalogChoices.value = {};
      selectedModelCode.value = '';
    }
    if (
      result?.status === 'MODEL_SELECTION_REQUIRED' &&
      !result.modelCandidates?.some((item) => item.modelCode === selectedModelCode.value)
    )
      selectedModelCode.value = '';
    preparation.value = result?.status ? result : { status: 'UNVERIFIED' };
  } catch {
    if (
      read === preparationRead &&
      selectedId.value === sid &&
      attachmentApi.session()?.token === owner
    )
      preparation.value = { status: 'UNVERIFIED' };
  } finally {
    if (read === preparationRead) preparationLoading.value = false;
  }
}

async function refresh(sid = selectedId.value, scroll = false) {
  if (!sid) return;
  loading.value = true;
  try {
    const [sessionData, messagesData] = await Promise.all([
      get(`/sessions/${sid}`),
      get(`/sessions/${sid}/messages?after=0`),
    ]);
    if (selectedId.value !== sid) return;
    reconcileAttempt(sessionStorage, sessionData);
    selected.value = sessionData;
    messages.value = messagesData.items || [];
    await loadPreparation(sid);
    if (sessionData.orderId) {
      try {
        order.value = await get(`/orders/${sessionData.orderId}`);
      } catch {
        order.value = null;
      }
    } else order.value = null;
    await loadList();
    if (scroll) await scrollToBottom();
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    loading.value = false;
  }
}

async function scrollToBottom() {
  await nextTick();
  if (messagePanel.value) messagePanel.value.scrollTop = messagePanel.value.scrollHeight;
}

let creatingSessionId;
async function choose(item) {
  if (uploading.value || sending.value || (working.value && item.id !== creatingSessionId)) return;
  if (pendingFiles.value.length && selectedId.value !== item.id) {
    notify('请先发送或移除已选证件，再切换报价会话。', 'error');
    return;
  }
  if (selectedId.value === item.id) {
    await refresh(item.id, true);
    return;
  }
  clearVehicleForm();
  quoteForm.value = initialQuoteForm();
  preparationRead++;
  preparation.value = { status: 'UNVERIFIED' };
  preparationLoading.value = false;
  catalogChoices.value = {};
  selectedModelCode.value = '';
  selectedId.value = item.id;
  selected.value = item;
  messages.value = [];
  await refresh(item.id, true);
  await loadCarriers();
}

async function createSession() {
  if (working.value || uploading.value || sending.value) return;
  if (pendingFiles.value.length) {
    notify('请先发送或移除已选证件，再新建报价会话。', 'error');
    return;
  }
  if (
    selected.value &&
    !confirm(
      '新建独立报价会创建一笔空白会话；原报价和待核实回执保持不变。不会复制旧资料、图片或方案，也不会调用保司。请在新会话重新核对资料。确认继续？',
    )
  )
    return;
  working.value = true;
  try {
    const created = await post('/sessions', { vehicleType: newVehicleType.value });
    quoteForm.value = initialQuoteForm();
    text.value = '';
    uploadStatus.value = null;
    await loadList();
    creatingSessionId = created.id;
    try {
      await choose(created);
    } finally {
      creatingSessionId = undefined;
    }
    notify('独立报价会话已创建；资料和方案均未从旧单复制，请重新核对。');
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    working.value = false;
  }
}

async function loadCarriers() {
  if (!selected.value) return;
  try {
    const result = await get('/carriers');
    carriers.value = result.items || [];
    // Readiness never silently changes the user's selected insurer.
  } catch {
    carriers.value = [];
  }
}

function openVehicleForm() {
  if (!vehicleForm.value) {
    review.open(selected.value?.vehicleRevision);
    vehicleForm.value = {
      ...initialVehicle(),
      ...selected.value?.vehicle,
      vehicleType: selected.value?.vehicleType,
    };
  }
}
function clearVehicleForm() {
  recovery.cancel();
  review.clear();
  vehicleForm.value = null;
  ocrConflicts.value = {};
  restoredReview.value = [];
  touchedVehicleFields.clear();
  recognition.value = null;
}
async function reloadVehicleForm() {
  if (working.value || !vehicleStale.value) return;
  working.value = true;
  try {
    const latest = await review.reload();
    if (!latest) return;
    clearVehicleForm();
    selected.value = latest;
    if (editable.value && !quotePending.value) openVehicleForm();
    notify('已载入最新资料；请重新核对。未保存或提交报价。');
  } finally {
    working.value = false;
  }
}
async function focusVehicleForm() {
  openVehicleForm();
  await nextTick();
  vehicleFormEl.value?.scrollIntoView({ block: 'nearest' });
}
function resolveOcr(key, candidate) {
  touchedVehicleFields.add(key);
  const next = chooseOcr(vehicleForm.value, ocrConflicts.value, key, candidate);
  vehicleForm.value = next.fields;
  ocrConflicts.value = next.conflicts;
}

function imageError(file) {
  if (!file) return '文件为空。';
  const ext = (file.name?.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
  const mime =
    file.type ||
    { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] ||
    '';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime))
    return '只支持 JPG、PNG、WEBP 图片。';
  if (file.size > 10 * 1024 * 1024) return '单张图片不能超过 10MB。';
  return '';
}

function addFiles(fileList) {
  if (!editable.value || sending.value || uploading.value || working.value) return;
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return notify('没有可添加的图片。', 'error');
  const accepted = [];
  const errors = [];
  for (const file of incoming) {
    const error = imageError(file);
    if (error) {
      errors.push(`${file.name || '文件'}：${error}`);
      continue;
    }
    if (pendingFiles.value.length + accepted.length >= 8) {
      errors.push('一次最多选择 8 张证件图片。');
      break;
    }
    accepted.push(file);
  }
  if (accepted.length) pendingFiles.value = [...pendingFiles.value, ...accepted];
  if (errors.length) notify(errors.join(' '), 'error');
}

function removeQueuedFile(index) {
  pendingFiles.value = pendingFiles.value.filter((_, i) => i !== index);
}

async function uploadFile(file, index, total, sid, owner) {
  if (!file || !editable.value || uploading.value || working.value) return { status: 'STALE' };
  uploading.value = true;
  const current = () => selectedId.value === sid && attachmentApi.session()?.token === owner;
  try {
    return await attachAndRecognize({
      current,
      update: (text) => {
        uploadStatus.value = { sid, text: `第 ${index}/${total} 张 · ${text}` };
      },
      upload: (progress) => uploadAttachment(attachmentApi, sid, file, progress),
      attach: async (fileId) => {
        await post(`/sessions/${sid}/messages`, {
          content: '已上传资料',
          clientMessageId: uid(),
          fileId,
        });
        if (current()) await refresh(sid, true).catch(() => {});
      },
      recognize: (fileId) => recognize(fileId, sid),
    });
  } finally {
    uploading.value = false;
  }
}

function onFileChange(event) {
  const files = event.target.files;
  event.target.value = '';
  addFiles(files);
}

function isFileDrag(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}

function dragOver(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragActive.value = editable.value && !uploading.value && !sending.value && !working.value;
}

function dragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) dragActive.value = false;
}

function dropFiles(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragActive.value = false;
  if (!editable.value || uploading.value || sending.value || working.value) return;
  const files = Array.from(event.dataTransfer.files || []);
  if (!files.length) return notify('无法读取拖入的文件，请使用图片按钮选择。', 'error');
  addFiles(files);
}

async function recognize(fileId, sid = selected.value?.id) {
  if (!sid || selectedId.value !== sid || !editable.value || working.value) return;
  recovery.cancel();
  const owner = attachmentApi.session()?.token;
  const current = () => selectedId.value === sid && attachmentApi.session()?.token === owner;
  working.value = true;
  try {
    const result = await post(`/sessions/${sid}/ocr`, { fileId }, { timeout: 120000 });
    if (!current()) return;
    if (result.status === 'RECOGNIZED' && result.vehicle) {
      recognition.value = {
        status: result.status,
        vehicle: result.vehicle || {},
        message: '已整理出以下资料，请人工核对后确认。',
      };
      openVehicleForm();
      const reviewed = reviewOcr(
        vehicleForm.value,
        selected.value?.vehicle,
        result.vehicle,
        ocrConflicts.value,
        touchedVehicleFields,
      );
      vehicleForm.value = reviewed.fields;
      ocrConflicts.value = reviewed.conflicts;
      review.remember([result]);
      notify('资料识别完成，请核对后确认。');
    } else {
      recognition.value = {
        status: result.status || 'MANUAL_REQUIRED',
        vehicle: {},
        message: result.message || '暂未能自动识别，请手动填写并核对。',
      };
      openVehicleForm();
      notify(recognition.value.message, 'error');
    }
    await refresh(sid, true).catch(() => {});
    await scrollToBottom();
    return result.status === 'RECOGNIZED' && result.vehicle ? 'ready' : 'manual';
  } catch (e) {
    if (current()) {
      openVehicleForm();
      notify('资料已上传，识别未完成，可手动核对。', 'error');
    }
    return 'manual';
  } finally {
    working.value = false;
  }
}

async function persistVehicle() {
  if (!editable.value || !vehicleForm.value || vehicleStale.value) return null;
  if (Object.keys(ocrConflicts.value).length) {
    notify('请先处理资料中标记的识别差异。', 'error');
    return null;
  }
  recovery.cancel();
  const body = {
    ...vehicleForm.value,
    vehicleType: selected.value.vehicleType,
    seatCount: vehicleForm.value.seatCount === '' ? undefined : Number(vehicleForm.value.seatCount),
  };
  const saved = await review.save(body);
  if (!saved) return null;
  selected.value = saved;
  clearVehicleForm();
  return saved;
}

async function saveVehicle() {
  if (!editable.value || !vehicleForm.value || working.value || vehicleStale.value) return;
  working.value = true;
  try {
    const saved = await persistVehicle();
    if (!saved) return;
    await refresh(selectedId.value, true);
    await loadCarriers();
    notify('车辆资料已确认并保存；尚未向保司提交报价。');
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    working.value = false;
  }
}

async function saveAndRequestQuote() {
  if (!canSaveAndRequote.value || !vehicleForm.value || working.value || vehicleStale.value) return;
  if (Object.keys(ocrConflicts.value).length)
    return notify('请先处理资料中标记的识别差异。', 'error');
  const selection = quoteInput();
  if (!supportedCarriers.value.some((item) => item.platformCode === selection.platformCode))
    return notify('请先明确选择本次有权限的报价渠道；不会自动换保司。', 'error');
  if (
    !confirm(
      '将先保存本次人工核对的资料，再按当前渠道与方案发起一次新报价。旧报价与原回执保持可查；不会重新 OCR、核保、支付或出单。若资料或目录校验失败则只保存、不报价。确认执行这两个动作？',
    )
  )
    return;
  const sid = selected.value.id;
  const owner = attachmentApi.session()?.token;
  working.value = true;
  try {
    const saved = await persistVehicle();
    if (!saved) return;
    // The server is authoritative after the PUT: never submit against a stale
    // version, another login, a newly pending OCR review, or a changed session.
    const current = await get(`/sessions/${sid}`);
    if (
      !savedRequoteContextMatches({
        sid,
        owner,
        activeSid: selectedId.value,
        activeOwner: attachmentApi.session()?.token,
        saved,
        current,
      })
    ) {
      notify('资料已保存，但会话或资料版本已变化；未提交新报价，请重新打开核对。', 'error');
      return;
    }
    selected.value = current;
    await loadPreparation(sid);
    await loadCarriers();
    if (
      !canQuote.value ||
      hasPendingOcr(current) ||
      quoteForm.value.platformCode !== selection.platformCode
    ) {
      notify('资料已保存，但当前渠道、必填资料或识别草稿尚未满足报价条件；未提交新报价。', 'error');
      return;
    }
    await submitQuoteForSession(sid, current.vehicleRevision, selection, owner);
  } catch (e) {
    notify('资料或报价未完成：' + e.message + '。请先刷新核对原记录；系统不会自动重报。', 'error');
  } finally {
    working.value = false;
  }
}

async function send() {
  const content = text.value.trim();
  const files = [...pendingFiles.value];
  if (
    (!content && !files.length) ||
    !editable.value ||
    sending.value ||
    uploading.value ||
    working.value
  )
    return;
  const sid = selected.value.id;
  const owner = attachmentApi.session()?.token;
  sending.value = true;
  text.value = '';
  pendingFiles.value = [];
  try {
    const batch = await sendAttachmentBatch(files, async (file, index, total) => {
      if (selectedId.value !== sid || attachmentApi.session()?.token !== owner)
        return { status: 'STALE' };
      return uploadFile(file, index, total, sid, owner);
    });
    if (batch.status !== 'SENT') {
      // Drop the uncertain item; keep only files that were never attempted.
      pendingFiles.value = batch.remaining;
      if (content) text.value = content;
      notify(
        batch.status === 'ATTACH_UNKNOWN'
          ? '证件已上传但关联回执未确认；已停止本批后续发送，请刷新会话核对。未自动重传。'
          : batch.status === 'STALE'
            ? '会话已变化，未发送的证件已保留在输入区。'
            : '上传回执未确认；已停止本批后续发送，请刷新会话核对。未自动重传。',
        'error',
      );
      return;
    }
    if (content) {
      await post(`/sessions/${sid}/messages`, {
        content,
        clientMessageId: uid(),
        aiAssist: true,
      });
    }
    await refresh(sid, true);
    if (files.length && content)
      notify(`已发送 ${files.length} 张证件和说明，识别结果请人工核对。`);
    else if (files.length) notify(`已发送 ${files.length} 张证件，识别结果请人工核对。`);
  } catch (e) {
    if (content) text.value = content;
    notify(e.message, 'error');
  } finally {
    sending.value = false;
  }
}

function onComposerKeydown(event) {
  submitComposerOnEnter(event, () => void send());
}

function quoteInput() {
  if (preparation.value.status === 'NOT_STARTED') return buildQuoteInput(quoteForm.value);
  if (currentPreparation.value) {
    const result = preparedCatalogInput(quoteForm.value, preparation.value, catalogChoices.value);
    if (result.error) throw new Error(result.error);
    return result.input;
  }
  throw new Error('本会话已有或尚未核实保司原单；请查询原准备结果，不要按旧三方案另建单。');
}

function preparationMarker(sid, revision) {
  const name = `tk-preparation-${sid}`;
  const raw = sessionStorage.getItem(name);
  if (raw) {
    try {
      const saved = JSON.parse(raw);
      if (saved.revision === revision && typeof saved.key === 'string' && saved.key)
        return { ...saved, existing: true };
    } catch {
      /* Fail closed below. */
    }
    throw new Error('本机原准备编号与当前资料不一致，请查询原单或新建独立报价。');
  }
  const marker = { key: uid(), revision };
  sessionStorage.setItem(name, JSON.stringify(marker));
  return marker;
}

async function beginPreparation() {
  if (!canStartPreparation.value || working.value || preparing.value) return;
  const sid = selected.value.id;
  const revision = Number(selected.value.vehicleRevision);
  const owner = attachmentApi.session()?.token;
  if (!Number.isSafeInteger(revision) || revision <= 0)
    return notify('请先保存并核对车辆资料。', 'error');
  const markerName = `tk-preparation-${sid}`;
  const hasMarker = Boolean(sessionStorage.getItem(markerName));
  if (
    !confirm(
      hasMarker
        ? '上次准备未有确定回执。将使用原请求编号再次提交：若服务端已受理，仅返回原记录；若此前未受理，可能首次创建保司原单。不会生成新请求编号。确认继续？'
        : '开始泰康报价准备会向保司创建本笔原单并读取当前车辆险种目录，可能发生外部写入；此动作不算费、不核保、不支付、不出单。刷新或查看目录不会重复建单。确认开始？',
    )
  )
    return;
  let marker;
  try {
    marker = preparationMarker(sid, revision);
  } catch (e) {
    notify(e.message, 'error');
    return;
  }
  working.value = true;
  preparing.value = true;
  try {
    const result = await post(
      `/sessions/${sid}/quote-preparations`,
      { idempotencyKey: marker.key, vehicleRevision: revision },
      { timeout: 240000 },
    );
    if (selectedId.value !== sid || attachmentApi.session()?.token !== owner) return;
    preparation.value = result;
    catalogChoices.value = {};
    await loadPreparation(sid);
    notify(
      result.status === 'PREPARED'
        ? '本笔保司原单已准备；请逐项核对本车目录后再提交报价。'
        : result.status === 'MODEL_SELECTION_REQUIRED'
          ? '本笔保司原单有多个车型候选；请人工核对并明确选择，未自动选择或算费。'
          : result.message || '原单准备尚无确定目录，请查询原准备结果。',
      result.status === 'PREPARED' ? 'success' : 'error',
    );
  } catch (e) {
    await loadPreparation(sid);
    notify(`准备请求未得到确定回执：${e.message}。未自动重发；请查询原准备结果。`, 'error');
  } finally {
    preparing.value = false;
    working.value = false;
  }
}

async function resolveModel() {
  if (!canResolveModel.value) return;
  const sid = selected.value.id;
  const pid = preparation.value.id;
  const revision = Number(selected.value.vehicleRevision);
  const modelCode = selectedModelCode.value;
  const modelName = preparation.value.modelCandidates.find(
    (item) => item.modelCode === modelCode,
  )?.modelName;
  const owner = attachmentApi.session()?.token;
  const exists = Boolean(sessionStorage.getItem(`tk-model-resolution-${sid}-${pid}`));
  if (
    !confirm(
      exists
        ? `将再次使用原车型选择请求编号核查「${modelName}」。若服务端未曾受理，可能首次写入保司原单；不会换车型或新建原单。确认继续？`
        : `确认在本笔已创建的保司原单上选择车型「${modelName}」（代码 ${modelCode}）？这会向保司写入车型选择，但不重新建单、不算费、不核保或支付。`,
    )
  )
    return;
  let marker;
  try {
    marker = rememberModelResolution(sessionStorage, sid, pid, revision, modelCode, uid);
  } catch (e) {
    notify(e.message, 'error');
    return;
  }
  working.value = true;
  try {
    const result = await post(
      `/sessions/${sid}/quote-preparations/${encodeURIComponent(pid)}/model-resolution`,
      { idempotencyKey: marker.key, vehicleRevision: revision, modelCode },
      { timeout: 240000 },
    );
    if (selectedId.value !== sid || owner !== attachmentApi.session()?.token) return;
    preparation.value = result;
    await loadPreparation(sid);
    notify(
      result.status === 'PREPARED'
        ? '已在原单上确认车型并取得本车目录；请逐项核对后报价。'
        : result.message || '原单车型选择尚未确认，请查询原选择回执。',
      result.status === 'PREPARED' ? 'success' : 'error',
    );
  } catch (e) {
    await loadPreparation(sid);
    notify(`车型选择回执未确认：${e.message}。未自动重试或换车型。`, 'error');
  } finally {
    working.value = false;
  }
}

async function checkModelResolution() {
  const current = preparation.value;
  if (
    working.value ||
    !selected.value ||
    !current?.id ||
    !current.resolutionId ||
    !['PREPARING', 'OUTCOME_UNKNOWN'].includes(current.status)
  )
    return;
  const sid = selected.value.id;
  working.value = true;
  try {
    const result = await post(
      `/sessions/${sid}/quote-preparations/${encodeURIComponent(current.id)}/model-resolution/check-result`,
      {},
    );
    await loadPreparation(sid);
    notify(
      result.status === 'PREPARED'
        ? '已取得原单车型选择与目录；未新建保司单。'
        : '原单车型选择仍未有确定目录；未重试或换车型。',
      result.status === 'PREPARED' ? 'success' : 'error',
    );
  } catch (e) {
    await loadPreparation(sid);
    notify(`原车型选择查询未完成：${e.message}。未重新选择或建单。`, 'error');
  } finally {
    working.value = false;
  }
}

async function checkPreparation() {
  const current = preparation.value;
  if (
    working.value ||
    !selected.value ||
    !current?.id ||
    current.resolutionId ||
    !['PREPARING', 'OUTCOME_UNKNOWN'].includes(current.status)
  )
    return;
  const sid = selected.value.id;
  working.value = true;
  try {
    const result = await post(
      `/sessions/${sid}/quote-preparations/${encodeURIComponent(current.id)}/check-result`,
      {},
    );
    await loadPreparation(sid);
    notify(
      result.status === 'PREPARED'
        ? '已取得原准备目录；未新建保司单。'
        : '原准备仍未有确定目录；未重建或自动续报。',
      result.status === 'PREPARED' ? 'success' : 'error',
    );
  } catch (e) {
    await loadPreparation(sid);
    notify(`原准备查询未完成：${e.message}。未重建保司单。`, 'error');
  } finally {
    working.value = false;
  }
}

async function checkQuote(quote = null) {
  if (working.value || !selected.value) return;
  const sid = selected.value.id;
  const q =
    quote || quoteRows.value.find((row) => ['PROCESSING', 'OUTCOME_UNKNOWN'].includes(row.status));
  working.value = true;
  try {
    const result = await checkOriginalResult(sid, q, post, () => refresh(sid));
    if (['PROCESSING', 'OUTCOME_UNKNOWN'].includes(result?.status))
      notify('原报价尚无确定回执，未重新提交。');
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    working.value = false;
  }
}

async function submitQuoteForSession(sid, expectedRevision, selection, owner) {
  if (
    selectedId.value !== sid ||
    attachmentApi.session()?.token !== owner ||
    Number(selected.value?.vehicleRevision) !== Number(expectedRevision) ||
    !canQuote.value
  )
    throw new Error('报价前会话或资料已变化，请重新核对');
  if (!quoteForm.value.platformCode) {
    notify('当前组织没有可用的报价渠道，请联系管理员或转人工。', 'error');
    return;
  }
  if (
    preparation.value.status !== 'NOT_STARTED' &&
    (!currentPreparation.value ||
      selection.preparationId !== preparation.value.id ||
      selection.platformCode !== 'TAIKANG')
  )
    throw new Error('当前报价方案未绑定本笔已准备的泰康目录，未提交。');
  let openVehicleFormAfterRefresh = false;
  const input = { ...selection, vehicleRevision: expectedRevision };
  try {
    const result = await submitReviewedQuote({
      storage: sessionStorage,
      sid,
      input,
      newKey: uid,
      read: () => get('/sessions/' + sid, { signal: new AbortController().signal }),
      send: (body) => post('/sessions/' + sid + '/quotes', body, { timeout: 240000 }),
      confirmRetry: () =>
        confirm('查询未找到原请求。是否使用原请求编号和相同资料重试？不会新建编号。'),
    });
    await refresh(sid, true);
    notify(
      result.status === 'QUOTED'
        ? '报价已返回，请人工核对险种与金额。'
        : result.message || '报价需要人工处理。',
      result.status === 'QUOTED' ? 'success' : 'error',
    );
  } catch (e) {
    if (e.code === 'VEHICLE_REVISION_CHANGED') openVehicleFormAfterRefresh = true;
    notify(e.message, 'error');
    await refresh(sid).catch(() => {});
    if (openVehicleFormAfterRefresh && selectedId.value === sid) openVehicleForm();
  }
}

async function requestQuote() {
  if (!canQuote.value || working.value) return;
  const sid = selected.value.id;
  const revision = selected.value.vehicleRevision;
  const owner = attachmentApi.session()?.token;
  working.value = true;
  try {
    await loadPreparation(sid);
    if (
      !canQuote.value ||
      selectedId.value !== sid ||
      Number(selected.value?.vehicleRevision) !== Number(revision)
    )
      throw new Error('原单准备或资料状态已变化，请查询原单并重新核对');
    const selection = quoteInput();
    await submitQuoteForSession(sid, revision, selection, owner);
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    working.value = false;
  }
}

async function submitApplication() {
  if (!activeQuoted.value || !editable.value || working.value) return;
  if (!confirm('确认客户已核对资料、险种和保费？这将提交投保审核申请，不代表已付款或已出单。'))
    return;
  const sid = selected.value.id;
  const keyName = `tk-order-${sid}`;
  let key = sessionStorage.getItem(keyName);
  if (!key) {
    key = uid();
    sessionStorage.setItem(keyName, key);
  }
  working.value = true;
  try {
    order.value = await post(`/sessions/${sid}/orders`, {
      quoteId: latestQuote.value.id,
      idempotencyKey: key,
      confirmed: true,
    });
    await refresh(sid, true);
    notify('投保审核申请已提交，后续请在订单管理中跟进。');
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    working.value = false;
  }
}

async function handoff() {
  if (!selected.value || !editable.value || working.value) return;
  working.value = true;
  try {
    selected.value = await post(`/sessions/${selected.value.id}/handoff`, {
      reason: '需要人工核价或核验资料',
    });
    await refresh(selectedId.value, true);
    notify('已转入人工处理队列。');
  } catch (e) {
    notify(e.message, 'error');
  } finally {
    working.value = false;
  }
}

watch(
  () => quoteForm.value.plan,
  (plan) => {
    if (plan === 'COMPULSORY') return;
    if (plan === 'FULL') {
      quoteForm.value.thirdPartyAmount = '3000000';
      quoteForm.value.driverAmount = '20000';
      quoteForm.value.passengerAmount = '20000';
      quoteForm.value.medicalAmount = '500000';
    } else {
      quoteForm.value.thirdPartyAmount = '2000000';
      quoteForm.value.driverAmount = '10000';
      quoteForm.value.passengerAmount = '10000';
      quoteForm.value.medicalAmount = '200000';
    }
  },
);

onMounted(loadList);
</script>

<template>
  <section class="quote-desk">
    <div class="page-heading quote-heading">
      <div>
        <span class="eyebrow">QUOTE DESK</span>
        <h1>报价工作台</h1>
        <p>上传资料 → 核对信息 → 获取报价 → 确认提交审核</p>
      </div>
      <div class="new-session-tools">
        <select v-model="newVehicleType" aria-label="新报价车辆类型">
          <option value="CAR">家用车</option>
          <option value="TRUCK">货车</option>
          <option value="MOTORCYCLE">摩托车</option>
        </select>
        <button
          class="button primary"
          :disabled="working || uploading || sending"
          @click="createSession"
        >
          <Icon name="plus" :size="16" />新建独立报价
        </button>
      </div>
    </div>
    <div v-if="mode === 'demo'" class="quote-info environment-note">
      <Icon
        name="info"
        :size="16"
      />请只传测试图片，上传后手动填写。当前未连接真实保险公司，模拟金额不能作为正式报价。
    </div>

    <div class="quote-workspace">
      <aside class="quote-list card">
        <header>
          <div>
            <h2>报价会话</h2>
            <p>{{ sessions.length }} 个</p>
          </div>
          <button
            class="icon-button"
            aria-label="刷新列表"
            :disabled="listLoading"
            @click="loadList"
          >
            <Icon name="refresh" :size="17" />
          </button>
        </header>
        <div class="quote-list-items">
          <button
            v-for="item in sessions"
            :key="item.id"
            class="quote-session"
            :class="{ selected: selectedId === item.id }"
            @click="choose(item)"
            :disabled="working || uploading || sending"
          >
            <span class="quote-session-avatar"><Icon name="car" :size="18" /></span
            ><span class="quote-session-copy"
              ><b>{{ item.vehicle?.ownerName || '待补客户资料' }}</b
              ><small
                >{{ item.vehicle?.plateNo || '未填写车牌' }} ·
                {{ vehicleTypes[item.vehicleType] || item.vehicleType }}</small
              ><small>{{ date(item.updatedAt) }}</small></span
            ><StatusBadge :value="item.status" />
          </button>
          <div v-if="listLoading && !sessions.length" class="loading-line">正在加载会话…</div>
          <EmptyState
            v-else-if="!sessions.length"
            title="还没有报价会话"
            text="新建会话后，上传资料即可开始报价。"
            icon="chat"
          />
        </div>
      </aside>

      <section v-if="selected" class="quote-chat card">
        <header class="quote-chat-header">
          <div>
            <span class="quote-chat-avatar">{{ ownerLabel.slice(0, 1) }}</span>
            <div>
              <h2>{{ ownerLabel }}</h2>
              <p>{{ vehicleTypes[selected.vehicleType] || selected.vehicleType }} · 网页报价</p>
            </div>
          </div>
          <div class="quote-chat-actions">
            <StatusBadge :value="selected.status" /><button
              class="button small"
              :disabled="loading"
              @click="refresh(selectedId)"
            >
              <Icon name="refresh" :size="15" />刷新
            </button>
          </div>
        </header>
        <div class="quote-steps">
          <span class="done"><i>1</i>资料核对</span
          ><span :class="{ done: selected.stage >= 3 }"><i>2</i>方案报价</span
          ><span :class="{ done: !!selected.orderId }"><i>3</i>投保审核</span>
        </div>
        <div
          v-if="selected.vehicleType === 'TRUCK' || selected.vehicleType === 'MOTORCYCLE'"
          class="quote-info"
        >
          <Icon name="info" :size="17" />{{
            selected.vehicleType === 'TRUCK'
              ? '货车资料和承保条件需人工核验，识别后请转人工处理。'
              : '摩托车报价需人工核验，资料确认后请转人工处理。'
          }}
        </div>
        <div class="quote-messages" ref="messagePanel">
          <div class="quote-start">会话开始于 {{ date(selected.createdAt) }}</div>
          <div
            v-for="message in messages"
            :key="message.id"
            class="quote-message"
            :class="{
              outgoing: ['USER', 'SERVICE'].includes(message.role),
              assistant: ['ASSISTANT', 'AI_ASSISTANT'].includes(message.role),
              system: message.role === 'SYSTEM',
            }"
          >
            <template v-if="message.role === 'SYSTEM'"
              ><span>{{ message.content }}</span></template
            >
            <template v-else
              ><small
                >{{
                  message.role === 'USER'
                    ? selected.ownerName || '业务员'
                    : message.role === 'SERVICE'
                      ? '业务员'
                      : '报价助手'
                }}
                · {{ date(message.createdAt) }}</small
              >
              <div class="quote-bubble">
                <p v-if="message.content">{{ message.content }}</p>
                <QuoteImage
                  v-if="message.fileId"
                  :file-id="message.fileId"
                  :file-name="message.fileName"
                  @ocr="recognize($event, selectedId)"
                /></div
            ></template>
          </div>
          <div v-if="recognition" class="recognition-reply">
            <div>
              <span class="bot-mark"><Icon name="shield" :size="16" /></span
              ><b>报价助手 · 资料整理</b>
            </div>
            <p>{{ recognition.message }}</p>
            <dl v-if="recognition.status === 'RECOGNIZED'">
              <div
                v-for="(label, key) in {
                  plateNo: '车牌',
                  ownerName: '车主',
                  brandModel: '品牌型号',
                  vin: '车架号',
                  engineNo: '发动机号',
                  registerDate: '注册日期',
                  issueDate: '发证日期',
                }"
                :key="key"
              >
                <dt>{{ label }}</dt>
                <dd>{{ recognition.vehicle[key] || '未识别' }}</dd>
              </div>
            </dl>
            <button class="button small" @click="focusVehicleForm">
              {{ vehicleForm ? '继续核对资料' : '打开资料核对' }}
            </button>
          </div>
          <div v-if="loading" class="loading-line">正在同步消息…</div>
          <div v-if="selected.orderId" class="application-reply">
            <b>投保审核申请已提交</b>
            <p>
              申请单 {{ order?.orderNo || '已登记' }} ·
              {{ statusName(order?.status || 'PENDING_REVIEW') }}
            </p>
            <small>该状态表示等待人工审核，不代表付款或保险单已签发。</small>
            <button class="text-link" @click="emit('navigate', 'orders')">查看订单进度</button>
          </div>
        </div>

        <div v-if="!editable" class="quote-readonly">
          <Icon name="lock" :size="16" />此会话已结束或已提交申请，聊天记录仍可查看。
        </div>
        <form
          v-else
          class="quote-composer"
          :class="{ 'drag-active': dragActive }"
          @submit.prevent="send"
          @dragenter="dragOver"
          @dragover="dragOver"
          @dragleave="dragLeave"
          @drop="dropFiles"
        >
          <div v-if="dragActive" class="quote-drop-overlay">
            <Icon name="upload" :size="22" />松开鼠标添加证件，可一次多选
          </div>
          <p class="ai-privacy-note">
            AI辅助建议仅供参考，不构成正式报价或承保承诺；以本系统报价流程实际返回结果为准。
          </p>
          <div class="quote-tools">
            <button
              type="button"
              class="icon-button"
              title="选择多张证件图片"
              aria-label="选择多张证件图片"
              :disabled="uploading || working || sending"
              @click="fileInput?.click()"
            >
              <Icon name="image" :size="19" /></button
            ><span role="status" aria-live="polite" data-upload-status>{{
              uploadStatus && uploadStatus.sid === selected?.id
                ? uploadStatus.text
                : pendingFiles.length
                  ? `已选 ${pendingFiles.length} 张证件，按 Enter 一起发送`
                  : '拖入或选择证件图片（最多 8 张）'
            }}</span
            ><input
              ref="fileInput"
              type="file"
              class="hidden-file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              @change="onFileChange"
            />
          </div>
          <ul v-if="pendingFiles.length" class="attachment-queue" aria-label="待发送证件图片">
            <li
              v-for="(file, index) in pendingFiles"
              :key="`${file.name}-${file.size}-${file.lastModified}-${index}`"
            >
              <span>{{ file.name }}</span>
              <button
                type="button"
                :aria-label="`移除 ${file.name}`"
                :disabled="sending"
                @click="removeQueuedFile(index)"
              >
                移除
              </button>
            </li>
          </ul>
          <textarea
            v-model="text"
            maxlength="2000"
            rows="2"
            placeholder="可以询问报价所需资料或补充说明…"
            @keydown="onComposerKeydown"
          />
          <div class="quote-composer-bottom">
            <small>Enter 发送 · Shift + Enter 换行</small
            ><button
              class="button primary small"
              :disabled="sending || uploading || working || (!text.trim() && !pendingFiles.length)"
            >
              {{
                sending
                  ? '发送中…'
                  : pendingFiles.length
                    ? `发送 ${pendingFiles.length} 张`
                    : '发送'
              }}<Icon name="send" :size="14" />
            </button>
          </div>
        </form>
      </section>

      <section v-else class="quote-chat quote-empty card">
        <div class="quote-empty-icon"><Icon name="chat" :size="38" /></div>
        <h2>开始一笔网页报价</h2>
        <p>创建报价会话，上传行驶证，<br />由助手整理资料并由你人工确认。</p>
        <div class="quote-empty-steps">
          <span>上传车辆资料</span><span>核对识别结果</span><span>提交报价申请</span>
        </div>
      </section>

      <aside v-if="selected" class="quote-side">
        <section class="card quote-side-card">
          <header>
            <div>
              <h2>车辆资料</h2>
              <p>核对无误后才能报价</p>
            </div>
            <button v-if="editable" class="text-link" @click="focusVehicleForm">
              {{ vehicleForm ? '定位表单' : '编辑' }}
            </button>
          </header>
          <button
            v-if="canRestore"
            type="button"
            class="button small"
            :disabled="restoring || working || uploading"
            @click="recovery.recover"
          >
            {{ restoring ? '正在读取草稿…' : '恢复识别草稿' }}（{{
              selected.pendingOcrDraftCount
            }}）
          </button>
          <div v-if="vehicleForm" ref="vehicleFormEl" class="vehicle-form">
            <div v-if="vehicleStale" class="notice amber ocr-conflicts" role="alert">
              <strong>当前表单不是最新资料，未保存。</strong>
              <p>已保留本次填写内容。载入最新资料将放弃此表单，请先核对需要保留的手工修改。</p>
              <button
                type="button"
                class="button small"
                :disabled="working"
                @click="reloadVehicleForm"
              >
                放弃本表单并载入最新资料
              </button>
            </div>
            <p v-if="restoredReview.length" class="notice amber ocr-conflicts">
              以下字段有图片未能辨清，请对照原件核对：{{
                restoredReview.map((k) => ocrLabels[k]).join('、')
              }}。
            </p>
            <div
              v-if="Object.keys(ocrConflicts).length"
              class="notice amber ocr-conflicts"
              role="status"
            >
              <b>识别结果与现有资料不同</b>
              <p>已保留表单值。请对照原件逐项选择；选择只改草稿，不会保存或报价。</p>
              <div v-for="(choices, key) in ocrConflicts" :key="key">
                <strong>{{ ocrLabels[key] }}</strong>
                <button type="button" class="button small" @click="resolveOcr(key)">
                  保留表单值
                </button>
                <button
                  v-for="value in choices"
                  :key="value"
                  type="button"
                  class="button small"
                  @click="resolveOcr(key, value)"
                >
                  采用识别值：{{ candidateLabel(key, value) }}
                </button>
              </div>
            </div>
            <label
              v-for="(label, key) in {
                plateNo: '车牌号',
                ownerName: '车主姓名',
                phone: '联系电话',
                vin: '车架号 VIN',
                engineNo: '发动机号',
                brandModel: '品牌型号',
                registerDate: '注册日期',
                issueDate: '发证日期',
                idNumber: '身份证号',
                address: '联系地址',
                seatCount: '座位数',
                useNature: '使用性质',
              }"
              :key="key"
              >{{ label
              }}<input
                v-model="vehicleForm[key]"
                @input="touchedVehicleFields.add(key)"
                @change="touchedVehicleFields.add(key)"
                :type="key.endsWith('Date') ? 'date' : 'text'"
                :inputmode="key === 'phone' ? 'numeric' : undefined"
                :placeholder="`${label}${['plateNo', 'ownerName', 'vin', 'engineNo', 'brandModel', 'registerDate', 'issueDate', 'useNature', 'seatCount'].includes(key) ? '（必填）' : ''}`"
            /></label>
            <button
              class="button primary block"
              :disabled="working || vehicleStale || Object.keys(ocrConflicts).length > 0"
              @click="saveVehicle"
            >
              {{ working ? '保存中…' : '确认资料并继续' }}
            </button>
            <button
              v-if="canSaveAndRequote"
              type="button"
              class="button block"
              :disabled="working || vehicleStale || Object.keys(ocrConflicts).length > 0"
              @click="saveAndRequestQuote"
            >
              保存并重新报价（需再次确认）
            </button>
            <small v-if="canSaveAndRequote" class="form-hint"
              >仅第二个按钮会在保存后发起一次报价；处理中或结果待核实的原单请先查询，或另建空白会话。</small
            >
            <small class="form-hint">请核对OCR识别结果。证件信息仅用于本次报价与投保审核。</small>
          </div>
          <dl v-else class="vehicle-summary">
            <div
              v-for="(label, key) in {
                plateNo: '车牌号',
                ownerName: '车主姓名',
                vin: '车架号',
                brandModel: '品牌型号',
                registerDate: '注册日期',
                phone: '联系电话',
              }"
              :key="key"
            >
              <dt>{{ label }}</dt>
              <dd>{{ selected.vehicle?.[key] || '待填写' }}</dd>
            </div>
          </dl>
        </section>

        <section class="card quote-side-card plan-card">
          <header>
            <div>
              <h2>报价方案</h2>
              <p>选择后由报价通道返回结果</p>
            </div>
          </header>
          <div
            v-if="selected.vehicleType === 'CAR' && preparation.status === 'UNVERIFIED'"
            class="quote-warning"
          >
            准备状态尚未核实，已暂停新报价，避免重复建保司原单。
            <button
              type="button"
              class="button small"
              :disabled="preparationLoading || working"
              @click="loadPreparation(selectedId)"
            >
              只读查询准备状态
            </button>
          </div>
          <div
            v-if="
              selected.vehicleType === 'CAR' &&
              !['NOT_STARTED', 'UNVERIFIED'].includes(preparation.status)
            "
            class="preparation-status"
          >
            <b>本笔泰康原单准备 · {{ preparation.status }}</b>
            <small>平台准备编号：{{ preparation.id || '待核实' }}</small>
            <small v-if="preparation.supplierOrderId"
              >保司原单编号：{{ preparation.supplierOrderId }}</small
            >
            <small v-if="preparation.resolutionId"
              >车型选择请求编号：{{ preparation.resolutionId }}</small
            >
            <small v-if="preparation.selectedModelCode"
              >已提交车型代码：{{ preparation.selectedModelCode }}</small
            >
            <p v-if="preparation.message">{{ preparation.message }}</p>
            <button
              type="button"
              class="button small"
              :disabled="working || preparationLoading"
              @click="loadPreparation(selectedId)"
            >
              只读刷新已存目录
            </button>
            <div
              v-if="
                preparation.status === 'MODEL_SELECTION_REQUIRED' &&
                preparation.modelCandidates?.length
              "
              class="model-candidates"
            >
              <p>
                本笔原单返回多个车型；请对照证件和官方型号明确选择。默认不选，不能由系统代选第一项。
              </p>
              <label
                >官方车型候选
                <select
                  v-model="selectedModelCode"
                  :disabled="working || preparationLoading || mode === 'demo'"
                >
                  <option value="" disabled>请人工选择一项</option>
                  <option
                    v-for="candidate in preparation.modelCandidates"
                    :key="candidate.modelCode"
                    :value="candidate.modelCode"
                  >
                    {{ candidate.modelName }} · {{ candidate.modelCode }}
                  </option>
                </select>
              </label>
              <button
                type="button"
                class="button small"
                :disabled="!canResolveModel"
                @click="resolveModel"
              >
                确认车型并继续原单准备（会写入保司）
              </button>
            </div>
            <button
              v-if="
                ['PREPARING', 'OUTCOME_UNKNOWN'].includes(preparation.status) &&
                !preparation.resolutionId
              "
              type="button"
              class="button small"
              :disabled="working || preparationLoading"
              @click="checkPreparation"
            >
              查询原准备回执（不重建）
            </button>
            <button
              v-if="
                ['PREPARING', 'OUTCOME_UNKNOWN'].includes(preparation.status) &&
                preparation.resolutionId
              "
              type="button"
              class="button small"
              :disabled="working || preparationLoading"
              @click="checkModelResolution"
            >
              查询原车型选择回执（不重试）
            </button>
            <p v-if="!currentPreparation">
              本会话已开始保司原单准备，不能退回旧方案另建单。请查询原单；需要另一笔报价时新建独立报价。
            </p>
          </div>
          <div v-if="currentPreparation" class="catalog-panel">
            <b>本车实时报价目录 · riskType {{ preparation.catalog.riskType }}</b>
            <p>
              下列名称、单位和档位均来自本笔已保存目录。保司原有选中标记仅供核对，不会自动代你选第一档。
            </p>
            <p v-if="quoteRows.length" class="catalog-error">
              本笔原单已有报价记录，只能查询原报价；需要另一笔请新建独立报价。
            </p>
            <div v-for="row in catalogRows" :key="row.code" class="catalog-row">
              <div class="catalog-row-heading">
                <strong>{{ row.name }}</strong
                ><small
                  >代码 {{ row.code
                  }}<template v-if="row.parentCode"> · 主险 {{ row.parentCode }}</template></small
                >
              </div>
              <small
                >当前目录标记：{{ row.selected ? '已选' : '未选'
                }}<template v-if="row.unit"> · 单位 {{ row.unit }}</template></small
              >
              <label
                v-if="
                  quoteForm.plan !== 'COMPULSORY' &&
                  catalogRowKind(row.code) === 'main' &&
                  (catalogRowOptions(row).length ||
                    (row.offAction === '0' &&
                      row.offSource === 'PROTOCOL' &&
                      !['102', '202'].includes(row.code)))
                "
              >
                本次保额<select
                  v-model="catalogChoices[row.code]"
                  :disabled="!canEditPlan || working"
                >
                  <option value="" disabled>请明确选择本车档位</option>
                  <option
                    v-if="
                      row.offAction === '0' &&
                      row.offSource === 'PROTOCOL' &&
                      !['102', '202'].includes(row.code)
                    "
                    :value="catalogOffChoice"
                  >
                    关闭（0 元协议动作，非保司档位）
                  </option>
                  <option
                    v-for="option in catalogRowOptions(row)"
                    :key="`${option.label}-${option.value}`"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label
                v-else-if="
                  quoteForm.plan === 'FULL' &&
                  catalogRowKind(row.code) === 'loss' &&
                  row.deductibleOptions?.length
                "
              >
                车损免赔<select
                  v-model="catalogChoices[row.code]"
                  :disabled="!canEditPlan || working"
                >
                  <option value="" disabled>请明确选择本车免赔档位</option>
                  <option
                    v-for="option in row.deductibleOptions"
                    :key="`${option.label}-${option.value}`"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label
                v-else-if="
                  quoteForm.plan !== 'COMPULSORY' &&
                  catalogRowKind(row.code) === 'additional' &&
                  (catalogRowOptions(row).length || row.offAction)
                "
              >
                本次附加险<select
                  v-model="catalogChoices[row.code]"
                  :disabled="!canEditPlan || working"
                >
                  <option value="" disabled>请选择档位或明确关闭</option>
                  <option
                    v-if="row.offAction && row.offSource === 'PROTOCOL'"
                    :value="catalogOffChoice"
                  >
                    关闭/不投保（协议动作，非保司档位）
                  </option>
                  <option
                    v-for="option in catalogRowOptions(row)"
                    :key="`${option.label}-${option.value}`"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <small v-else-if="row.options?.length"
                >目录可选：{{ row.options.map((option) => option.label).join('、') }}</small
              >
            </div>
            <p v-if="catalogDraft?.error" class="catalog-error">{{ catalogDraft.error }}</p>
          </div>
          <div v-if="activeQuoted && !vehicleForm" class="quote-result">
            <div v-if="latestQuote.requestedSelection" class="quote-requested">
              <b>本次请求方案（非保司实时报费）</b>
              <p>方案：{{ latestQuote.requestedSelection.plan || latestQuote.plan || '未返回' }}</p>
              <p
                v-for="(label, field) in {
                  thirdPartyAmount: '三者险请求保额',
                  driverAmount: '司机每座请求保额',
                  passengerAmount: '乘客每座请求保额',
                  medicalAmount: '三者医保外请求保额',
                  medicalDriverAmount: '司机医保外请求保额',
                  medicalPassengerAmount: '乘客医保外请求保额',
                }"
                :key="field"
                v-show="latestQuote.requestedSelection[field] !== undefined"
              >
                {{ label }}：{{ latestQuote.requestedSelection[field] }} 元
              </p>
              <p v-if="latestQuote.requestedSelection.preparationId">
                目录准备编号：{{ latestQuote.requestedSelection.preparationId }}
              </p>
              <p
                v-for="(choice, code) in latestQuote.requestedSelection.additionalCovers || {}"
                :key="code"
              >
                附加险/免赔代码 {{ code }}：{{ choice }}
              </p>
              <small
                >上方为提交时冻结的请求；以下保额与保费以本次保司实际回包为准，不用请求值补充返回值。</small
              >
            </div>
            <div class="quote-total">
              <small
                >保司实际返回 ·
                {{ latestQuote.insurerName || latestQuote.providerName || '报价结果' }}</small
              ><strong>¥ {{ money(latestQuote.totalPremium) }}</strong>
            </div>
            <div class="quote-result-rows">
              <span
                >商业险 <b>¥ {{ money(latestQuote.commercialPremium) }}</b></span
              ><span
                >交强险 <b>¥ {{ money(latestQuote.compulsoryPremium) }}</b></span
              ><span
                >车船税 <b>¥ {{ money(latestQuote.vehicleTax) }}</b></span
              >
            </div>
            <div class="coverage-lines">
              <div
                v-for="(line, index) in (latestQuote.coverages || []).map(coverageDetails)"
                :key="`${line.code}-${index}`"
                class="coverage-line"
              >
                <div class="coverage-heading">
                  <span>{{ line.name }}</span
                  ><small v-if="line.code">代码 {{ line.code }}</small>
                </div>
                <div class="coverage-values">
                  <span
                    >返回保额 <b>{{ line.amount }}</b></span
                  >
                  <span
                    >实际保费 <b>{{ line.premium }}</b></span
                  >
                  <span v-if="line.serviceCount !== null"
                    >服务次数 <b>{{ line.serviceCount }}</b></span
                  >
                </div>
              </div>
            </div>
            <small class="form-hint">平台确认截止：{{ date(latestQuote.validUntil) }}</small>
            <p>平台报价编号：{{ latestQuote.id }}</p>
            <p v-if="!latestQuote.demo && latestQuote.supplierQuoteRef">
              保司报价编号：{{ latestQuote.supplierQuoteRef }}
            </p>
            <div v-if="mode === 'demo' || latestQuote.demo" class="quote-warning">
              当前结果不是保险公司实际核价，暂不能提交正式投保。
            </div>
            <button
              v-else
              class="button primary block"
              :disabled="working"
              @click="submitApplication"
            >
              确认并提交投保审核
            </button>
          </div>
          <template v-else>
            <div v-if="quotePending" class="quote-warning">
              <Icon name="info" :size="16" /><span
                >报价处理中或结果待核实。请查询原报价；需另一笔报价时使用“新建独立报价”，不会自动沿用旧资料。</span
              >
            </div>
            <template
              v-else-if="selected.vehicleType === 'TRUCK' || selected.vehicleType === 'MOTORCYCLE'"
              ><div class="quote-warning">当前车型需要人工核价，转交人工处理。</div>
              <button class="button block" :disabled="working" @click="handoff">
                转人工处理
              </button></template
            >
            <template v-else>
              <label class="quote-control"
                >报价渠道<select
                  v-model="quoteForm.platformCode"
                  :disabled="!canEditPlan || working"
                >
                  <option value="" disabled>请选择本次报价渠道</option>
                  <option
                    v-for="carrier in supportedCarriers"
                    :key="carrier.platformCode"
                    :value="carrier.platformCode"
                  >
                    {{ carrier.displayName }}
                  </option>
                </select></label
              >
              <div v-if="!supportedCarriers.length" class="quote-warning">
                当前组织暂无可用的在线报价通道，请联系管理员或转人工处理。
              </div>
              <label class="quote-control"
                >险种方案<select v-model="quoteForm.plan" :disabled="!canEditPlan || working">
                  <option value="COMPULSORY">交强险</option>
                  <option value="STANDARD">标准方案</option>
                  <option value="FULL">保障增强方案</option>
                </select></label
              >
              <div
                v-if="preparation.status === 'NOT_STARTED' && quoteForm.plan !== 'COMPULSORY'"
                class="coverage-controls"
              >
                <label
                  >三者险保额<select
                    v-model="quoteForm.thirdPartyAmount"
                    :disabled="!canEditPlan || working"
                  >
                    <option value="1000000">100 万</option>
                    <option value="2000000">200 万</option>
                    <option value="3000000">300 万</option>
                    <option value="5000000">500 万</option>
                    <option value="10000000">1000 万</option>
                  </select></label
                ><label
                  >司机 / 乘客座位险<input
                    v-model="quoteForm.driverAmount"
                    type="number"
                    min="0"
                    :disabled="!canEditPlan || working"
                  /><small>每座保额（元），乘客同步</small></label
                ><label
                  >医保外医疗费用<select
                    v-model="quoteForm.medicalAmount"
                    :disabled="!canEditPlan || working"
                  >
                    <option value="0">不选择</option>
                    <option value="100000">10 万</option>
                    <option value="200000">20 万</option>
                    <option value="500000">50 万</option>
                  </select></label
                >
              </div>
              <div
                v-if="
                  preparation.status === 'NOT_STARTED' &&
                  quoteForm.platformCode === 'TAIKANG' &&
                  !quoteRows.length
                "
                class="quote-warning preparation-action"
              >
                <p>
                  如需选择本车实际主附险、车损免赔或服务档位，请先明确创建保司原单并读取目录。仅点击下方按钮会发起准备；刷新和查看不会建单。
                </p>
                <p v-if="mode === 'demo'">
                  当前为演示环境，准备按钮不可用且不会创建保司原单；旧三方案只返回模拟结果。
                </p>
                <button
                  type="button"
                  class="button small"
                  :disabled="!canStartPreparation || working || preparing"
                  @click="beginPreparation"
                >
                  {{ preparing ? '正在准备原单…' : '开始泰康报价准备（会创建保司原单）' }}
                </button>
              </div>
              <p
                v-if="preparation.status === 'NOT_STARTED' && quoteForm.platformCode === 'TAIKANG'"
                class="form-hint legacy-plan-note"
              >
                未使用目录选项：沿用兼容的交强险 / 标准 / 增强方案；直接提交也可能创建保司原单。
              </p>
              <button
                class="button primary block"
                :disabled="!canQuote || working"
                @click="requestQuote"
              >
                {{
                  working
                    ? '正在请求报价…'
                    : currentPreparation
                      ? '按本车目录提交报价'
                      : '提交报价（未使用目录选项）'
                }}
              </button>
              <button
                v-if="!supportedCarriers.length"
                class="button block"
                :disabled="working"
                @click="handoff"
              >
                转人工处理
              </button>
              <p v-if="!canQuote && editable" class="form-hint">
                请先补齐必填车辆信息并点击“确认资料并继续”。
              </p>
            </template>
          </template>
          <div v-if="latestQuote && !activeQuoted" class="quote-status">
            <StatusBadge :value="latestQuote.status" />
            <p>{{ latestQuote.message || '当前报价不可确认，请检查状态或重新核对。' }}</p>
            <button
              v-if="
                ['MANUAL_REQUIRED', 'FAILED', 'OUTCOME_UNKNOWN'].includes(latestQuote.status) &&
                editable
              "
              class="button small"
              :disabled="working"
              @click="handoff"
            >
              转人工处理
            </button>
            <p>平台报价编号：{{ latestQuote.id }}</p>
            <button
              v-if="quotePending"
              class="button small"
              :disabled="loading || working"
              @click="checkQuote()"
            >
              查询原报价
            </button>
          </div>
          <div v-if="quoteRows.length" class="quote-history">
            <b>本会话报价历史（原记录不覆盖）</b>
            <details v-for="item in quoteRows" :key="item.id">
              <summary>
                {{ statusName(item.status) }} · 第 {{ item.revision || '—' }} 次 ·
                {{ item.providerName || item.platformCode || '报价平台' }}
              </summary>
              <p>平台报价编号：{{ item.id }}</p>
              <p>资料版本：{{ item.vehicleRevision || '—' }} · 方案：{{ item.plan || '—' }}</p>
              <p v-if="item.status === 'QUOTED'">实际总保费：¥ {{ money(item.totalPremium) }}</p>
              <p v-if="item.supplierQuoteRef">保司报价编号：{{ item.supplierQuoteRef }}</p>
              <button
                v-if="['PROCESSING', 'OUTCOME_UNKNOWN'].includes(item.status)"
                type="button"
                class="button small"
                :disabled="loading || working"
                @click="checkQuote(item)"
              >
                按该编号查询原回执
              </button>
            </details>
          </div>
        </section>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.quote-desk {
  min-width: 0;
}
.quote-heading {
  align-items: center;
}
.new-session-tools {
  display: flex;
  align-items: center;
  gap: 10px;
}
.new-session-tools select {
  min-width: 112px;
}
.quote-workspace {
  display: grid;
  grid-template-columns: minmax(230px, 275px) minmax(390px, 1fr) minmax(270px, 310px);
  align-items: stretch;
  gap: 16px;
  min-height: 650px;
}
.quote-list,
.quote-chat,
.quote-side-card {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: #fff;
}
.quote-list {
  display: flex;
  flex-direction: column;
  max-height: 760px;
  overflow: hidden;
}
.quote-list > header,
.quote-side-card > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 17px 18px;
  border-bottom: 1px solid #f0f2f4;
}
.quote-list h2,
.quote-side-card h2 {
  font-size: 15px;
}
.quote-list header p,
.quote-side-card header p {
  margin-top: 5px;
  color: var(--muted);
  font-size: 12px;
}
.quote-list-items {
  overflow-y: auto;
  padding: 6px;
}
.quote-session {
  display: flex;
  width: 100%;
  gap: 10px;
  align-items: center;
  padding: 12px 9px;
  border-radius: 10px;
  text-align: left;
}
.quote-session:hover,
.quote-session.selected {
  background: #fff5ef;
}
.quote-session-avatar {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  color: var(--primary);
  background: #fff0e7;
  border-radius: 11px;
}
.quote-session-copy {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.quote-session-copy b {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quote-session-copy small {
  font-size: 10px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quote-chat {
  min-height: 650px;
  height: min(760px, calc(100vh - 220px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.quote-chat-header {
  min-height: 68px;
  padding: 13px 17px;
  border-bottom: 1px solid #eef0f2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.quote-chat-header > div:first-child {
  display: flex;
  align-items: center;
  gap: 10px;
}
.quote-chat-avatar {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  background: linear-gradient(145deg, #f19c66, #e76b2e);
  font-weight: 700;
}
.quote-chat-header h2 {
  font-size: 14px;
  margin-bottom: 4px;
}
.quote-chat-header p {
  color: var(--muted);
  font-size: 11px;
}
.quote-chat-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.quote-steps {
  height: 45px;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: clamp(16px, 4vw, 46px);
  border-bottom: 1px solid #f1f3f5;
  color: #9aa3ac;
  font-size: 11px;
}
.quote-steps span {
  display: flex;
  align-items: center;
  gap: 6px;
}
.quote-steps i {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-style: normal;
  background: #edf0f3;
  font-size: 10px;
}
.quote-steps .done {
  color: #ca632f;
}
.quote-steps .done i {
  color: white;
  background: #ed7d42;
}
.quote-info {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  color: #8a5d22;
  background: #fff8e9;
  font-size: 12px;
}
.quote-messages {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  padding: 18px;
  background: #f7f8fa;
}
.quote-start {
  text-align: center;
  font-size: 10px;
  color: #a3abb3;
  margin: 1px 0 17px;
}
.quote-message {
  max-width: 88%;
  margin: 0 0 13px;
}
.quote-message small {
  display: block;
  margin: 0 0 5px 2px;
  color: #9aa3ac;
  font-size: 10px;
}
.quote-bubble {
  display: inline-block;
  padding: 10px 12px;
  border-radius: 3px 12px 12px 12px;
  background: #fff;
  box-shadow: 0 2px 7px #3341550a;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.quote-bubble p {
  white-space: pre-wrap;
}
.quote-message.outgoing {
  margin-left: auto;
  text-align: right;
}
.quote-message.outgoing small {
  text-align: right;
}
.quote-message.outgoing .quote-bubble {
  text-align: left;
  color: #fff;
  background: #e9763e;
  border-radius: 12px 3px 12px 12px;
}
.quote-message.assistant .quote-bubble {
  border: 1px solid #edf0f3;
}
.quote-message.system {
  max-width: 100%;
  text-align: center;
  margin: 12px 0;
  color: #929ba5;
  font-size: 11px;
}
.recognition-reply,
.application-reply {
  margin: 14px 0;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid #f3e1d4;
  background: #fff;
  font-size: 12px;
}
.recognition-reply > div {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
}
.recognition-reply > p,
.application-reply p {
  color: #66717d;
  margin-bottom: 9px;
}
.bot-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  color: white;
  background: #4174b5;
  border-radius: 7px;
}
.recognition-reply dl {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 12px;
  margin: 10px 0 12px;
}
.recognition-reply dl div {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.recognition-reply dt {
  color: var(--muted);
  font-size: 10px;
}
.recognition-reply dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-weight: 600;
  font-size: 11px;
}
.application-reply {
  border-color: #cfe8db;
  background: #f5fbf7;
}
.application-reply > b {
  display: block;
  margin-bottom: 7px;
  color: #22734e;
}
.application-reply small {
  color: #7f8b84;
  font-size: 10px;
}
.quote-composer {
  position: relative;
  padding: 10px 13px 12px;
  border-top: 1px solid #eef0f2;
  background: white;
}
.quote-composer.drag-active {
  outline: 2px dashed var(--primary);
  outline-offset: -5px;
  background: #fff8f3;
}
.quote-drop-overlay {
  position: absolute;
  z-index: 2;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  pointer-events: none;
  border-radius: 10px;
  color: #d65f28;
  background: #fffaf4ef;
  font-size: 14px;
  font-weight: 600;
}
.ai-privacy-note {
  margin: 0 0 12px;
  color: #495867;
  font-size: 14px;
  line-height: 1.6;
}
.quote-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.quote-tools select {
  padding: 6px 8px;
  font-size: 11px;
}
.quote-tools span {
  color: #586675;
  font-size: 14px;
  line-height: 1.5;
}
.attachment-queue {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  list-style: none;
  margin: 0 0 10px;
  padding: 0;
}
.attachment-queue li {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(100%, 360px);
  padding: 7px 10px;
  border: 1px solid #f1d6c7;
  border-radius: 9px;
  background: #fff8f3;
  color: #5f6b77;
  font-size: 13px;
}
.attachment-queue li span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attachment-queue li button {
  flex: none;
  color: #b5502a;
  font-size: 13px;
  font-weight: 600;
}
.quote-composer textarea {
  width: 100%;
  border: 0;
  padding: 5px 2px;
  min-height: 58px;
  resize: none;
  font-size: 15px;
}
.quote-composer textarea:focus {
  box-shadow: none;
}
.quote-composer-bottom {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.quote-composer-bottom small {
  color: #64707c;
  font-size: 13px;
}
.hidden-file {
  display: none;
}
.quote-readonly {
  padding: 13px 16px;
  display: flex;
  gap: 8px;
  align-items: center;
  border-top: 1px solid #eef0f2;
  color: #8b959f;
  font-size: 12px;
}
.quote-side {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.quote-side-card {
  overflow: hidden;
}
.vehicle-summary {
  margin: 0;
  padding: 12px 17px 16px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 10px;
}
.vehicle-summary div {
  min-width: 0;
}
.vehicle-summary dt {
  color: var(--muted);
  font-size: 10px;
  margin-bottom: 4px;
}
.vehicle-summary dd {
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.vehicle-form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  padding: 14px;
  max-height: 440px;
  overflow-y: auto;
}
.vehicle-form label {
  gap: 5px;
  font-size: 10px;
}
.vehicle-form input {
  width: 100%;
  min-height: 35px;
  padding: 7px 8px;
  font-size: 11px;
}
.vehicle-form .button,
.vehicle-form .form-hint {
  grid-column: 1 / -1;
}
.form-hint {
  display: block;
  margin-top: 8px;
  color: #929ba5;
  font-size: 10px;
  line-height: 1.5;
}
.plan-card {
  padding-bottom: 15px;
}
.quote-control {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 15px 0;
  font-size: 11px;
}
.quote-control select {
  padding: 8px 9px;
  font-size: 12px;
}
.coverage-controls {
  margin: 10px 15px 0;
  padding: 11px;
  display: grid;
  gap: 10px;
  border-radius: 10px;
  background: #f8f9fa;
}
.coverage-controls label {
  display: grid;
  grid-template-columns: 1fr 110px;
  align-items: center;
  gap: 8px;
  font-size: 10px;
}
.coverage-controls input,
.coverage-controls select {
  padding: 6px 7px;
  font-size: 11px;
}
.coverage-controls small {
  grid-column: 2;
  color: #939da7;
  font-size: 9px;
  margin-top: -5px;
}
.plan-card > .button,
.quote-result > .button {
  margin: 13px 15px 0;
  width: calc(100% - 30px);
}
.quote-warning {
  display: flex;
  gap: 8px;
  margin: 12px 15px;
  padding: 10px;
  border-radius: 9px;
  color: #8a5d22;
  background: #fff8e9;
  font-size: 11px;
  line-height: 1.5;
}
.preparation-action {
  display: grid;
}
.preparation-action .button {
  justify-self: start;
}
.preparation-status,
.catalog-panel {
  display: grid;
  gap: 7px;
  margin: 12px 15px;
  padding: 11px;
  border: 1px solid #e7e9ec;
  border-radius: 9px;
  font-size: 11px;
  line-height: 1.5;
}
.preparation-status small,
.catalog-panel small {
  color: #6d7884;
  overflow-wrap: anywhere;
}
.preparation-status .button {
  justify-self: start;
}
.model-candidates {
  display: grid;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  background: #f6f8fa;
}
.model-candidates label {
  display: grid;
  gap: 5px;
}
.model-candidates select {
  min-width: 0;
  width: 100%;
  padding: 7px;
}
.catalog-panel {
  max-height: 470px;
  overflow-y: auto;
  background: #fbfcfd;
}
.catalog-row {
  display: grid;
  gap: 5px;
  padding: 9px 0;
  border-top: 1px solid #e9edf0;
}
.catalog-row-heading {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: start;
}
.catalog-row-heading small {
  text-align: right;
}
.catalog-row label {
  display: grid;
  gap: 5px;
}
.catalog-row select {
  min-width: 0;
  width: 100%;
  padding: 7px;
  font-size: 11px;
}
.catalog-error {
  color: #aa4a2c;
  font-weight: 600;
}
.legacy-plan-note {
  margin: 9px 15px;
}
.quote-status {
  padding: 12px 15px 0;
  font-size: 11px;
}
.quote-status p {
  margin: 8px 0;
  color: #697581;
  line-height: 1.5;
}
.quote-history {
  display: grid;
  gap: 7px;
  margin: 14px 15px 0;
  padding-top: 11px;
  border-top: 1px solid #e9edf0;
  font-size: 11px;
}
.quote-history details {
  padding: 8px;
  border: 1px solid #edf0f3;
  border-radius: 7px;
}
.quote-history summary {
  cursor: pointer;
  line-height: 1.4;
}
.quote-history p {
  margin: 5px 0;
  overflow-wrap: anywhere;
}
.quote-result {
  padding-top: 13px;
}
.quote-requested {
  display: grid;
  gap: 4px;
  margin: 0 15px 12px;
  padding: 10px;
  border: 1px solid #e4e8ed;
  border-radius: 9px;
  background: #f9fafb;
  font-size: 11px;
  line-height: 1.5;
}
.quote-requested small {
  color: #64707c;
}
.quote-requested p {
  overflow-wrap: anywhere;
}
.quote-total {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 15px;
  padding: 13px;
  border-radius: 10px;
  background: #fff4ed;
}
.quote-total small {
  color: #946246;
  font-size: 10px;
}
.quote-total strong {
  color: #db652d;
  font-size: 25px;
}
.quote-result-rows {
  display: grid;
  gap: 8px;
  padding: 12px 16px;
}
.quote-result-rows span {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 11px;
}
.quote-result-rows b,
.coverage-line b {
  font-weight: 600;
}
.coverage-lines {
  display: grid;
  gap: 10px;
  border-top: 1px solid #eff1f3;
  padding: 10px 16px;
}
.coverage-line {
  display: grid;
  gap: 7px;
  padding-bottom: 9px;
  border-bottom: 1px solid #eff1f3;
  font-size: 11px;
}
.coverage-heading {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-weight: 600;
}
.coverage-heading small {
  color: #87919b;
  white-space: nowrap;
}
.coverage-values {
  display: grid;
  gap: 4px;
}
.coverage-values span {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: #6d7884;
}
.coverage-values b {
  color: #34404c;
  text-align: right;
  overflow-wrap: anywhere;
}
.quote-result .form-hint {
  margin: 0 16px;
}
.block {
  width: 100%;
}
.quote-empty {
  min-height: 650px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: #7b8793;
}
.quote-empty-icon {
  width: 72px;
  height: 72px;
  display: grid;
  place-items: center;
  border-radius: 22px;
  margin-bottom: 18px;
  color: #e87940;
  background: #fff0e7;
}
.quote-empty h2 {
  margin-bottom: 9px;
  color: #34404c;
  font-size: 19px;
}
.quote-empty p {
  font-size: 13px;
  line-height: 1.8;
}
.quote-empty-steps {
  display: flex;
  gap: 8px;
  margin-top: 22px;
}
.quote-empty-steps span {
  padding: 7px 10px;
  border-radius: 15px;
  background: #f5f6f7;
  font-size: 10px;
}
.quote-info {
  flex-shrink: 0;
}
:deep(.quote-image) {
  margin-top: 8px;
  width: min(250px, 100%);
}
:deep(.quote-image a) {
  display: block;
  border-radius: 8px;
  overflow: hidden;
  background: #f1f2f4;
}
:deep(.quote-image img) {
  display: block;
  max-width: 100%;
  max-height: 230px;
  object-fit: contain;
}
:deep(.quote-image small) {
  display: block;
  padding-top: 4px;
  color: #798491;
  font-size: 10px;
}
@media (max-width: 1200px) {
  .quote-workspace {
    grid-template-columns: 225px minmax(360px, 1fr);
  }
  .quote-side {
    grid-column: 2;
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
}
@media (max-width: 820px) {
  .quote-desk,
  .quote-workspace {
    width: 100%;
    max-width: 100%;
  }
  .quote-workspace {
    display: flex;
    flex-direction: column;
    min-height: 0;
    align-items: stretch;
  }
  .quote-list {
    width: 100%;
    max-height: 260px;
  }
  .quote-chat {
    width: 100%;
    height: 72vh;
    min-height: 560px;
  }
  .quote-side {
    width: 100%;
    display: flex;
  }
  .quote-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 14px;
  }
  .quote-empty {
    min-height: 420px;
  }
}
@media (max-width: 520px) {
  .quote-chat-header {
    padding: 10px;
  }
  .quote-steps {
    gap: 11px;
    font-size: 11px;
  }
  .quote-messages {
    padding: 12px;
  }
  .quote-chat-actions :deep(.badge) {
    display: none;
  }
  .new-session-tools {
    width: 100%;
  }
  .new-session-tools select {
    flex: 1;
  }
  .vehicle-form {
    grid-template-columns: 1fr;
  }
  .vehicle-form .button,
  .vehicle-form .form-hint {
    grid-column: auto;
  }
  .quote-session {
    gap: 7px;
  }
  .quote-session-copy small {
    max-width: 125px;
  }
}
</style>
