<script setup>
import { ref, onMounted } from 'vue';
import { get, post, put } from '../api.js';
import { date, userRoleName, vehicleTypes } from '../domain.js';
import Icon from '../components/Icon.vue';
import StatusBadge from '../components/StatusBadge.vue';
import EmptyState from '../components/EmptyState.vue';
import Pagination from '../components/Pagination.vue';
import SavedIntegrationCheck from '../components/SavedIntegrationCheck.vue';
import { unsavedIntegration } from '../integration-check.js';
const props = defineProps({ page: String, user: Object, notify: Function });
const data = ref({ items: [], total: 0 }),
  busy = ref(false),
  settingsLoaded = ref(false),
  error = ref(''),
  pageNo = ref(1),
  checking = ref(false),
  savingTaikang = ref(false),
  savingCarriers = ref(false),
  savingIntegrations = ref(false),
  checkResult = ref(null),
  carriers = ref([]),
  taikangForm = ref({
    username: '',
    password: '',
    provinceCode: '',
    provinceName: '',
    cityCode: '',
    cityName: '',
  }),
  integrations = ref({
    gatewayReachable: false,
    ai: { baseUrl: '', model: '', apiKeyConfigured: false },
    ocr: {
      provider: 'BAIDU',
      baseUrl: '',
      model: '',
      apiKeyConfigured: false,
      secretKeyConfigured: false,
      configured: false,
    },
  }),
  integrationForm = ref({
    ai: { baseUrl: '', model: '', apiKey: '', clearApiKey: false },
    ocr: { provider: 'BAIDU', baseUrl: '', model: '', apiKey: '', secretKey: '' },
  }),
  password = ref({ oldPassword: '', newPassword: '', repeat: '' });

function carrierLifecycleName(value) {
  return (
    {
      ACTIVE: '在用',
      PLANNED: '待接入',
      DISABLED: '已关闭',
      DEPRECATED: '已弃用',
    }[String(value || '').toUpperCase()] ||
    value ||
    '待确认'
  );
}
function carrierAdapterName(value) {
  return (
    {
      IMPLEMENTED: '已有适配器',
      AVAILABLE: '已有适配器',
      READY: '已有适配器',
      MANUAL_ONLY: '仅人工处理',
      NEEDS_ADAPTER: '待开发适配器',
      PLANNED: '待开发适配器',
    }[String(value || '').toUpperCase()] ||
    value ||
    '待确认'
  );
}
function canConfigureCarrier(item) {
  return (
    String(item.lifecycleStatus || '').toUpperCase() === 'ACTIVE' &&
    ['IMPLEMENTED', 'AVAILABLE', 'READY'].includes(String(item.adapterStatus || '').toUpperCase())
  );
}
function carrierStateTone(item) {
  const state = String(item.lifecycleStatus || '').toUpperCase();
  if (state === 'DEPRECATED') return 'gray';
  if (state === 'DISABLED') return 'gray';
  if (state === 'PLANNED') return 'amber';
  return item.quoteReady ? 'green' : 'amber';
}
function capabilityName(value) {
  return vehicleTypes[value] || value || '其他';
}
function carrierKindName(value) {
  return (
    {
      INSURER: '保险公司通道',
      PROVIDER: '报价执行平台',
      AGGREGATOR: '历史聚合平台',
      INTERNAL: '内部流程',
    }[String(value || '').toUpperCase()] ||
    value ||
    '报价平台'
  );
}
async function reload(p = pageNo.value) {
  if (props.page === 'account') return;
  pageNo.value = p;
  busy.value = true;
  settingsLoaded.value = false;
  error.value = '';
  try {
    data.value = await get(
      props.page === 'audit'
        ? `/audit?page=${p}&size=20`
        : props.page === 'carriers'
          ? '/settings/carriers'
          : props.page === 'integrations'
            ? '/settings/integrations'
            : '/settings/taikang',
      { cacheTtl: 0 },
    );
    if (props.page === 'carriers') {
      carriers.value = (data.value.items || []).map((item) => ({ ...item }));
    }
    if (props.page === 'taikang') {
      taikangForm.value = {
        username: '',
        password: '',
        provinceCode: data.value.provinceCode || '',
        provinceName: data.value.provinceName || '',
        cityCode: data.value.cityCode || '',
        cityName: data.value.cityName || '',
      };
    }
    if (props.page === 'integrations') {
      integrations.value = data.value;
      integrationForm.value = {
        ai: {
          baseUrl: data.value.ai?.baseUrl || '',
          model: data.value.ai?.model || '',
          apiKey: '',
          clearApiKey: false,
        },
        ocr: {
          provider: 'BAIDU',
          baseUrl: data.value.ocr?.baseUrl || '',
          model: data.value.ocr?.model || '',
          apiKey: '',
          secretKey: '',
          clearApiKey: false,
        },
      };
    }
    settingsLoaded.value = true;
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function saveCarriers() {
  savingCarriers.value = true;
  try {
    await put('/settings/carriers', {
      items: carriers.value.map(({ platformCode, enabled, priority }) => ({
        platformCode,
        enabled: canConfigureCarrier({
          ...carriers.value.find((item) => item.platformCode === platformCode),
          enabled,
        })
          ? !!enabled
          : false,
        priority: Number(priority) || 100,
      })),
    });
    props.notify('报价平台设置已保存；未接入的平台不会触发真实报价。');
    await reload();
  } catch (e) {
    props.notify(e.message, 'error');
  } finally {
    savingCarriers.value = false;
  }
}
async function saveTaikang() {
  if (!data.value.gatewayReachable) {
    props.notify('泰康独立网关未连接，请先启动网关服务。', 'error');
    return;
  }
  if (
    !data.value.credentialsConfigured &&
    (!taikangForm.value.username.trim() || !taikangForm.value.password)
  ) {
    props.notify('首次配置请填写泰康账号和密码。', 'error');
    return;
  }
  savingTaikang.value = true;
  checkResult.value = null;
  try {
    await put('/settings/taikang', taikangForm.value);
    taikangForm.value.password = '';
    props.notify('泰康账号配置已加密保存。真实报价仍由部署开关控制。');
    await reload();
  } catch (e) {
    props.notify(e.message, 'error');
  } finally {
    savingTaikang.value = false;
  }
}
async function check() {
  checking.value = true;
  checkResult.value = null;
  try {
    checkResult.value = await post('/settings/taikang/check', {}, { timeout: 120000 });
    await reload();
  } catch (e) {
    props.notify(e.message, 'error');
    await reload();
  } finally {
    checking.value = false;
  }
}
async function saveAi() {
  savingIntegrations.value = true;
  const clearApiKey = integrationForm.value.ai.clearApiKey;
  try {
    await put('/settings/integrations', { ai: integrationForm.value.ai });
    integrationForm.value.ai.apiKey = '';
    integrationForm.value.ai.clearApiKey = false;
    props.notify(
      clearApiKey ? '已清除 AI 密钥并停用该上游。' : 'AI 配置已加密保存；密钥不会回显。',
    );
    await reload();
  } catch (e) {
    props.notify(e.message, 'error');
  } finally {
    savingIntegrations.value = false;
  }
}
async function saveOcr() {
  if (!integrations.value.gatewayReachable) {
    props.notify('OCR 网关未连接，无法保存配置。', 'error');
    return;
  }
  savingIntegrations.value = true;
  const clearApiKey = integrationForm.value.ocr.clearApiKey;
  try {
    await put('/settings/integrations', { ocr: integrationForm.value.ocr });
    integrationForm.value.ocr.apiKey = '';
    integrationForm.value.ocr.secretKey = '';
    integrationForm.value.ocr.clearApiKey = false;
    props.notify(
      clearApiKey ? '已清除 OCR 密钥并停用识别服务。' : 'OCR 配置已加密保存；密钥不会回显。',
    );
    await reload();
  } catch (e) {
    props.notify(e.message, 'error');
  } finally {
    savingIntegrations.value = false;
  }
}
async function changePassword() {
  if (password.value.newPassword !== password.value.repeat) {
    props.notify('两次输入的新密码不一致。', 'error');
    return;
  }
  busy.value = true;
  try {
    await put('/auth/password', {
      oldPassword: password.value.oldPassword,
      newPassword: password.value.newPassword,
    });
    password.value = { oldPassword: '', newPassword: '', repeat: '' };
    props.notify('密码已修改，请使用新密码登录。');
  } catch (e) {
    props.notify(e.message, 'error');
  } finally {
    busy.value = false;
  }
}
onMounted(() => reload());
</script>
<template>
  <section>
    <div class="page-heading">
      <div>
        <span class="eyebrow">{{
          page === 'carriers'
            ? 'CARRIER CATALOG'
            : page === 'integrations'
              ? 'AI & OCR'
              : page === 'audit'
                ? 'AUDIT TRAIL'
                : page === 'account'
                  ? 'ACCOUNT SECURITY'
                  : 'CHANNEL CONFIGURATION'
        }}</span>
        <h1>
          {{
            page === 'carriers'
              ? '报价平台'
              : page === 'integrations'
                ? 'AI 与 OCR 配置'
                : page === 'audit'
                  ? '操作日志'
                  : page === 'account'
                    ? '账号安全'
                    : '泰康报价配置'
          }}
        </h1>
        <p>
          {{
            page === 'carriers'
              ? '查看本项目支持及规划中的保司通道，按组织维护可用平台与报价优先级。'
              : page === 'integrations'
                ? '维护 AI 辅助与证件识别服务。密钥仅在服务端加密保存，不会返回到浏览器。'
                : page === 'audit'
                  ? '查看关键业务操作和权限变更记录。'
                  : page === 'account'
                    ? '管理当前账号的登录密码。'
                    : '查看独立泰康通道状态，显式检查保险账号登录。'
          }}
        </p>
      </div>
      <button
        v-if="page !== 'account'"
        class="button"
        @click="reload()"
        :disabled="busy || savingCarriers || savingIntegrations || savingTaikang || checking"
      >
        <Icon name="refresh" :size="16" />刷新状态
      </button>
    </div>
    <div v-if="error" class="notice error">{{ error }}</div>
    <template v-if="(page === 'integrations' || page === 'taikang') && !settingsLoaded">
      <div v-if="!error" class="notice">正在读取配置状态…</div>
    </template>
    <template v-else-if="page === 'carriers'">
      <div class="notice amber carrier-catalog-note">
        <b>报价平台状态</b>
        <span>只有已接入并完成账号配置的平台可报价；待接入、停用和弃用的平台不会发送请求。</span>
      </div>
      <form class="carrier-catalog-grid" @submit.prevent="saveCarriers">
        <article v-for="carrier in carriers" :key="carrier.platformCode" class="card carrier-card">
          <div class="carrier-heading">
            <div>
              <span class="eyebrow">{{ carrierKindName(carrier.platformKind) }}</span>
              <h2>{{ carrier.displayName }}</h2>
              <code
                >{{ carrier.platformCode
                }}<span v-if="carrier.sourceCode"> · {{ carrier.sourceCode }}</span></code
              >
            </div>
            <span class="badge" :class="carrierStateTone(carrier)">
              {{
                carrier.quoteReady
                  ? carrier.enabled
                    ? '适配器已接入'
                    : '适配器可启用'
                  : carrierLifecycleName(carrier.lifecycleStatus)
              }}
            </span>
          </div>
          <dl class="settings-list carrier-settings-list">
            <div>
              <dt>适配器</dt>
              <dd>{{ carrierAdapterName(carrier.adapterStatus) }}</dd>
            </div>
            <div v-if="carrier.insurerCode">
              <dt>承保公司</dt>
              <dd>{{ carrier.insurerName }} · {{ carrier.insurerCode }}</dd>
            </div>
            <div>
              <dt>支持业务</dt>
              <dd>
                <span v-if="carrier.capabilities?.length">
                  {{
                    carrier.capabilities.map((cap) => capabilityName(cap.vehicleType)).join('、')
                  }}
                </span>
                <span v-else>待确认</span>
              </dd>
            </div>
            <div v-if="carrier.readinessMessage">
              <dt>当前状态</dt>
              <dd>{{ carrier.readinessMessage }}</dd>
            </div>
          </dl>
          <p v-if="carrier.notes" class="muted carrier-notes">{{ carrier.notes }}</p>
          <div v-if="carrier.capabilities?.length" class="carrier-capabilities">
            <span v-for="cap in carrier.capabilities" :key="cap.vehicleType" class="role-pill">
              {{ capabilityName(cap.vehicleType) }} · {{ carrierAdapterName(cap.status) }}
            </span>
          </div>
          <div class="carrier-controls">
            <label class="carrier-toggle">
              <input
                v-model="carrier.enabled"
                type="checkbox"
                :disabled="!canConfigureCarrier(carrier)"
              />
              <span>本组织启用</span>
            </label>
            <label class="carrier-priority">
              报价优先级
              <input
                v-model.number="carrier.priority"
                type="number"
                min="1"
                max="999"
                :disabled="!canConfigureCarrier(carrier)"
              />
            </label>
          </div>
          <p v-if="!canConfigureCarrier(carrier)" class="muted carrier-lock-note">
            完成适配和账号授权后可启用。
          </p>
        </article>
        <div v-if="!busy && !carriers.length" class="card carrier-empty">
          <EmptyState title="暂无报价平台目录" />
        </div>
        <div v-if="carriers.length" class="carrier-save-row">
          <button class="button primary" :disabled="savingCarriers || busy">
            {{ savingCarriers ? '正在保存…' : '保存平台设置' }}
          </button>
        </div>
      </form>
    </template>
    <template v-else-if="page === 'integrations'">
      <div class="notice" :class="integrations.gatewayReachable ? 'success' : 'amber'">
        <b>{{ integrations.gatewayReachable ? '识别网关已连接' : '识别网关未连接' }}</b>
        <span>AI 用于答疑，OCR 用于读取证件；两者都不计算保费。</span>
      </div>
      <div class="integration-grid">
        <section class="card integration-card">
          <div class="channel-header">
            <div class="channel-logo">AI</div>
            <div>
              <h2>AI 助手</h2>
              <p>答疑与资料引导</p>
            </div>
            <span class="badge" :class="integrations.ai.configured ? 'gray' : 'amber'">{{
              integrations.ai.configured ? '配置完整' : '配置不完整'
            }}</span>
          </div>
          <label
            >服务地址
            <input
              v-model="integrationForm.ai.baseUrl"
              type="url"
              required
              maxlength="2048"
              placeholder="https://服务域名/v1"
            />
          </label>
          <label
            >模型
            <input
              v-model="integrationForm.ai.model"
              required
              maxlength="120"
              placeholder="填写已授权的模型名称"
            />
          </label>
          <label
            >API 密钥
            <input
              v-model="integrationForm.ai.apiKey"
              type="password"
              autocomplete="new-password"
              maxlength="2048"
              :placeholder="integrations.ai.apiKeyConfigured ? '留空保持当前密钥' : '请输入密钥'"
            />
          </label>
          <label v-if="integrations.ai.apiKeyConfigured" class="carrier-toggle"
            ><input v-model="integrationForm.ai.clearApiKey" type="checkbox" />清除当前密钥</label
          >
          <small>更换服务地址时需填写对应密钥。</small>
          <button class="button primary" :disabled="savingIntegrations || busy" @click="saveAi">
            {{ savingIntegrations ? '正在加密保存…' : '保存 AI 配置' }}
          </button>
          <SavedIntegrationCheck
            kind="ai"
            :dirty="unsavedIntegration(integrationForm.ai, integrations.ai)"
            :disabled="savingIntegrations || busy"
            :account-id="user?.id"
          />
        </section>
        <section class="card integration-card">
          <div class="channel-header">
            <div class="channel-logo">OCR</div>
            <div>
              <h2>证件识别</h2>
              <p>百度 OCR · 结果需人工核对</p>
            </div>
            <span class="badge" :class="integrations.ocr.configured ? 'gray' : 'amber'">{{
              !integrations.gatewayReachable
                ? '状态未知'
                : integrations.ocr.configured
                  ? '配置完整'
                  : '配置不完整'
            }}</span>
          </div>
          <label
            >百度 API Key
            <input
              v-model="integrationForm.ocr.apiKey"
              type="password"
              autocomplete="new-password"
              maxlength="256"
              :placeholder="integrations.ocr.apiKeyConfigured ? '留空保持当前密钥' : '请输入密钥'"
            />
          </label>
          <label
            >百度 Secret Key
            <input
              v-model="integrationForm.ocr.secretKey"
              type="password"
              autocomplete="new-password"
              maxlength="256"
              :placeholder="
                integrations.ocr.secretKeyConfigured ? '留空保持当前密钥' : '请输入密钥'
              "
            />
          </label>
          <label
            v-if="integrations.ocr.apiKeyConfigured || integrations.ocr.secretKeyConfigured"
            class="carrier-toggle"
            ><input v-model="integrationForm.ocr.clearApiKey" type="checkbox" />清除当前密钥并停用
            OCR</label
          >
          <small>使用 220 已配置的识别配额；识别结果会先进入本系统供人工核对。</small>
          <button
            class="button primary"
            :disabled="savingIntegrations || busy || !integrations.gatewayReachable"
            @click="saveOcr"
          >
            {{ savingIntegrations ? '正在加密保存…' : '保存 OCR 配置' }}
          </button>
          <SavedIntegrationCheck
            kind="ocr"
            :dirty="unsavedIntegration(integrationForm.ocr, integrations.ocr)"
            :disabled="savingIntegrations || busy"
            :account-id="user?.id"
          />
        </section>
      </div>
    </template>
    <template v-else-if="page === 'taikang'"
      ><div class="channel-settings-layout">
        <section class="card">
          <div class="channel-header">
            <div class="channel-logo">TK</div>
            <div>
              <h2>泰康在线</h2>
              <p>独立车险报价通道</p>
            </div>
            <span class="badge" :class="data.liveConfigComplete ? 'green' : 'gray'">{{
              data.mode === 'demo'
                ? '模拟环境'
                : !data.gatewayReachable
                  ? '网关状态未知'
                  : data.liveConfigComplete
                    ? '真实报价配置完整'
                    : '真实报价条件未齐'
            }}</span>
          </div>
          <dl class="settings-list">
            <div>
              <dt>当前运行模式</dt>
              <dd>{{ data.mode === 'demo' ? '演示模式' : '真实业务模式' }}</dd>
            </div>
            <div>
              <dt>接口网关配置</dt>
              <dd>{{ data.gatewayConfigured ? '已配置' : '未配置' }}</dd>
            </div>
            <div>
              <dt>保险账号</dt>
              <dd>
                {{
                  !data.gatewayReachable
                    ? '状态未知'
                    : data.credentialsConfigured
                      ? data.accountMasked || '已保存'
                      : '尚未配置'
                }}
              </dd>
            </div>
            <div>
              <dt>承保地区</dt>
              <dd>
                {{ !data.gatewayReachable ? '状态未知' : data.provinceName || '未配置'
                }}{{ data.cityName ? ` · ${data.cityName}` : '' }}
              </dd>
            </div>
            <div>
              <dt>真实报价开关</dt>
              <dd>
                {{
                  !data.gatewayReachable ? '状态未知' : data.liveEnabled ? '由部署配置启用' : '关闭'
                }}
              </dd>
            </div>
            <div>
              <dt>上次登录检查（非持续在线）</dt>
              <dd>
                <StatusBadge :value="data.loginStatus || '未检查'" />
                <small v-if="data.loginCheckedAt">{{ date(data.loginCheckedAt) }}</small>
              </dd>
            </div>
          </dl>
          <form class="tk-account-form" @submit.prevent="saveTaikang">
            <h3>配置泰康账号</h3>
            <p class="form-help">
              账号密码保存在独立网关的加密文件中。维持原账号可留空；更换账号需重新输入该账号密码。密码不回显。
              配置账号不会自动启用真实报价。
            </p>
            <div class="form-grid">
              <label
                >泰康账号
                <input
                  v-model="taikangForm.username"
                  autocomplete="off"
                  maxlength="100"
                  :placeholder="
                    data.credentialsConfigured
                      ? `留空保留当前账号（${data.accountMasked}）`
                      : '请输入泰康账号'
                  "
                />
              </label>
              <label
                >泰康密码
                <input
                  v-model="taikangForm.password"
                  type="password"
                  autocomplete="new-password"
                  maxlength="200"
                  :placeholder="
                    data.credentialsConfigured ? '留空表示不修改密码' : '请输入泰康密码'
                  "
                />
              </label>
              <label
                >承保省份名称
                <input
                  v-model="taikangForm.provinceName"
                  maxlength="50"
                  placeholder="如：云南省"
                  required
                />
              </label>
              <label
                >承保省份代码
                <input
                  v-model="taikangForm.provinceCode"
                  inputmode="numeric"
                  maxlength="6"
                  pattern="\d{6}"
                  placeholder="6位数字代码"
                  required
                />
              </label>
              <label
                >承保城市名称
                <input
                  v-model="taikangForm.cityName"
                  maxlength="50"
                  placeholder="如：昆明市"
                  required
                />
              </label>
              <label
                >承保城市代码
                <input
                  v-model="taikangForm.cityCode"
                  inputmode="numeric"
                  maxlength="6"
                  pattern="\d{6}"
                  placeholder="6位数字代码"
                  required
                />
              </label>
            </div>
            <div class="form-actions">
              <button class="button primary" :disabled="savingTaikang || !data.gatewayReachable">
                {{ savingTaikang ? '正在加密保存…' : '保存泰康账号配置' }}
              </button>
            </div>
          </form>
          <div class="channel-actions">
            <button
              class="button primary"
              :disabled="
                checking ||
                busy ||
                savingTaikang ||
                data.mode === 'demo' ||
                !data.gatewayReachable ||
                !data.credentialsConfigured
              "
              @click="check"
            >
              <Icon name="shield" :size="17" />{{ checking ? '正在检查登录…' : '检查泰康账号登录' }}
            </button>
            <p>{{ data.message || '此操作只检查登录，不创建保险订单。' }}</p>
          </div>
          <div
            v-if="checkResult && data.gatewayReachable && checkResult.status === data.loginStatus"
            class="notice"
            :class="checkResult.status === 'ONLINE' ? 'success' : 'amber'"
          >
            <b>{{ checkResult.status }}</b
            ><span>{{ checkResult.message }}</span>
          </div>
        </section>
        <aside class="card side-help">
          <span class="eyebrow">CONNECTION NOTES</span>
          <h3>凭据与业务边界</h3>
          <p>
            保险账号和密码由独立泰康网关加密保存，网页只显示脱敏账号，密码不回显。真实报价需要部署管理员单独启用。
          </p>
          <div class="help-item">
            <Icon name="car" />
            <div>
              <b>家用车</b>
              <p>调用已接入的泰康报价协议。</p>
            </div>
          </div>
          <div class="help-item">
            <Icon name="headset" />
            <div>
              <b>货车与摩托车</b>
              <p>货车协议不支持时转人工；摩托车始终人工处理。</p>
            </div>
          </div>
          <div class="help-item">
            <Icon name="file" />
            <div>
              <b>投保申请</b>
              <p>用户确认后进入人工审核，不自动付款或出单。</p>
            </div>
          </div>
        </aside>
      </div></template
    ><template v-else-if="page === 'audit'"
      ><div class="card">
        <div class="card-header">
          <h3>关键操作记录</h3>
          <span class="muted">按当前权限展示</span>
        </div>
        <div v-if="busy" class="loading-line">正在加载审计…</div>
        <div class="table-wrap" v-if="data.items.length">
          <table>
            <thead>
              <tr>
                <th>操作时间</th>
                <th>操作人</th>
                <th>动作</th>
                <th>业务对象</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in data.items" :key="a.id">
                <td>{{ date(a.createdAt) }}</td>
                <td>{{ a.actorName || a.userName || a.actorId || '系统' }}</td>
                <td>
                  <span class="role-pill">{{ a.action }}</span>
                </td>
                <td class="mono truncate">{{ a.targetId || a.entityId || a.objectId || '—' }}</td>
                <td>{{ a.detail || a.summary || a.note || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else-if="!busy" title="暂无操作日志" /><Pagination
          :page="pageNo"
          :total="data.total"
          @change="reload"
        /></div></template
    ><template v-else
      ><div class="account-layout">
        <section class="card account-profile">
          <div class="large-avatar">{{ user.name?.slice(0, 1) }}</div>
          <h2>{{ user.name }}</h2>
          <span class="role-pill">{{ userRoleName(user) }}</span>
          <p>{{ user.orgName || '当前组织' }}</p>
          <div class="user-id">
            <small>用户 ID</small><code>{{ user.id }}</code>
          </div>
        </section>
        <form class="card password-form" @submit.prevent="changePassword">
          <h3>修改登录密码</h3>
          <p class="muted">至少 12 位，建议使用独立的强密码。</p>
          <label
            >当前密码<input
              v-model="password.oldPassword"
              type="password"
              autocomplete="current-password"
              required /></label
          ><label
            >新密码<input
              v-model="password.newPassword"
              type="password"
              autocomplete="new-password"
              required
              minlength="12"
              maxlength="128" /></label
          ><label
            >确认新密码<input
              v-model="password.repeat"
              type="password"
              autocomplete="new-password"
              required
              minlength="12"
              maxlength="128" /></label
          ><button class="button primary" :disabled="busy">
            {{ busy ? '正在保存…' : '修改密码' }}
          </button>
        </form>
      </div></template
    >
  </section>
</template>

<style scoped>
.carrier-catalog-note {
  margin-bottom: 18px;
}
.integration-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr));
  align-items: start;
  gap: 20px;
  margin-top: 20px;
}
.integration-card {
  display: grid;
  align-content: start;
  gap: 16px;
  padding: 24px;
}
.integration-card > label {
  display: grid;
  gap: 8px;
  color: #435263;
  font-size: 14px;
}
.integration-card input:not([type='checkbox']) {
  width: 100%;
  min-height: 46px;
  padding: 11px 13px;
  border: 1px solid var(--line, #e7ebf0);
  border-radius: 9px;
  color: var(--ink, #1a202c);
  background: white;
}
.integration-save-row {
  grid-column: 1 / -1;
}
.carrier-catalog-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  align-items: stretch;
  gap: 20px;
}
.carrier-card {
  display: flex;
  flex-direction: column;
  align-self: stretch;
  gap: 16px;
  padding: 22px;
}
.carrier-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.carrier-heading h2 {
  margin: 6px 0;
  font-size: 21px;
}
.carrier-heading code {
  font-size: 13px;
  color: var(--muted, #718096);
}
.carrier-settings-list {
  margin: 0;
}
.carrier-settings-list dd {
  text-align: right;
}
.carrier-notes,
.carrier-lock-note {
  margin: 0;
  line-height: 1.6;
}
.carrier-capabilities {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.carrier-controls {
  display: flex;
  align-items: end;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
  padding-top: 16px;
  border-top: 1px solid var(--line, #e7ebf0);
}
.carrier-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.carrier-toggle input {
  width: 18px;
  height: 18px;
}
.carrier-priority {
  display: grid;
  gap: 7px;
  font-size: 13px;
  color: var(--muted, #718096);
}
.carrier-priority input {
  width: 104px;
  min-height: 42px;
}
.carrier-save-row {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
}
.carrier-empty {
  grid-column: 1 / -1;
}
@media (max-width: 1024px) {
  .carrier-catalog-grid,
  .integration-grid {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));
  }
}
@media (max-width: 560px) {
  .carrier-catalog-grid,
  .integration-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .carrier-card,
  .integration-card {
    padding: 18px;
  }
  .carrier-settings-list > div {
    align-items: flex-start;
  }
  .carrier-settings-list dd {
    max-width: 62%;
  }
  .carrier-controls {
    align-items: center;
  }
}
</style>
