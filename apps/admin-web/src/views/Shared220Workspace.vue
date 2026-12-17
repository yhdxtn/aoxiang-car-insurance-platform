<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { get } from '../api.js';
import { personalPage } from '../../../shared/shared220-personal.mjs';
import {
  isWorkbenchCustomer,
  sharedMenu,
  sharedMenuForConfig,
  sharedName,
  sharedRole,
  sharedListPath,
  sharedPage,
  sharedColumns,
  sharedCells,
  sharedDetailPath,
  sharedDetailFields,
  sharedOffers,
} from '../shared220.js';
import Icon from '../components/Icon.vue';
import Modal from '../components/Modal.vue';
import Pagination from '../components/Pagination.vue';

const props = defineProps({ user: Object, page: String, sharedConfig: Object, quoteOnlyAvailable: Boolean, ocrAvailable: Boolean, assistantAvailable: Boolean });
const emit = defineEmits(['navigate', 'identity']);
const personal = computed(() => isWorkbenchCustomer(props.user));
const items = computed(() => sharedMenuForConfig(props.user, props.sharedConfig));
const entry = computed(() => items.value.find((item) => item.id === props.page));
const columns = computed(() => sharedColumns(props.page, props.user));
const data = ref(null),
  pageNo = ref(1),
  search = ref(''),
  busy = ref(false),
  error = ref('');
const selection = ref(null),
  detail = ref(null),
  detailBusy = ref(false),
  detailError = ref('');
const detailFields = computed(() =>
  selection.value ? sharedDetailFields(props.page, props.user, selection.value, detail.value) : [],
);
const offers = computed(() => sharedOffers(props.page, detail.value));
let generation = 0,
  detailGeneration = 0,
  alive = true;
async function reload(page = pageNo.value) {
  const current = ++generation;
  busy.value = true;
  error.value = '';
  data.value = null;
  closeDetail();
  try {
    const user = await get('/auth/me', { cacheTtl: 0 });
    if (!alive || current !== generation) return;
    emit('identity', user);
    const nativeEntry = sharedMenu(user).find((item) => item.id === props.page);
    if (!nativeEntry?.endpoint) throw new Error('当前身份没有此页面的读取权限。');
    const result = await get(sharedListPath(user, props.page, page, search.value), { cacheTtl: 0 });
    if (!alive || current !== generation) return;
    data.value = isWorkbenchCustomer(user) ? personalPage(result, page) : sharedPage(result, nativeEntry.array, page);
    pageNo.value = data.value.page;
  } catch (e) {
    if (alive && current === generation) error.value = e.message;
  } finally {
    if (alive && current === generation) busy.value = false;
  }
}
function canOpen(row) {
  try {
    return !!sharedDetailPath(props.user, props.page, row);
  } catch {
    return false;
  }
}
async function open(row) {
  const current = ++detailGeneration;
  selection.value = row;
  detail.value = null;
  detailError.value = '';
  detailBusy.value = true;
  try {
    const result = await get(sharedDetailPath(props.user, props.page, row), { cacheTtl: 0 });
    if (alive && current === detailGeneration) detail.value = result;
  } catch (e) {
    if (alive && current === detailGeneration) detailError.value = e.message;
  } finally {
    if (alive && current === detailGeneration) detailBusy.value = false;
  }
}
function closeDetail() {
  detailGeneration++;
  selection.value = null;
  detail.value = null;
}
onMounted(() => {
  if (props.page !== 'dashboard') reload();
});
onUnmounted(() => {
  alive = false;
  generation++;
  detailGeneration++;
});
</script>

<template>
  <section class="shared-workspace">
    <div class="page-heading">
      <div>
        <span class="eyebrow">SHARED WORKSPACE · 220</span>
        <h1>{{ entry?.label || '共享工作台' }}</h1>
        <p>{{ personal ? '仅显示当前账号本人的业务记录。' : '沿用 220 后台身份与权限，直接读取同一套业务记录。' }}</p>
      </div>
      <button v-if="page !== 'dashboard'" class="button" :disabled="busy" @click="reload()">
        <Icon name="refresh" :size="18" />刷新记录
      </button>
    </div>

    <template v-if="page === 'dashboard'">
      <div class="card shared-identity">
        <div class="shared-identity-icon"><Icon name="shield" :size="30" /></div>
        <div>
          <h2>{{ sharedName(user) }}</h2>
          <p v-if="personal">{{ sharedRole(user) }} · {{ user.username || sharedName(user) }}</p>
          <p v-else>
            {{ sharedRole(user) }}<template v-if="user.tenant"> · {{ user.tenant.name }}</template
            ><template v-if="user.primaryOrganization">
              · {{ user.primaryOrganization.name }}</template
            >
          </p>
          <p v-if="!personal" class="muted">登录由 220 验证；组织范围和数据权限由 220 实时检查。</p>
        </div>
      </div>
      <div class="shared-entry-grid">
        <button
          v-for="item in items.filter((item) => item.endpoint || item.quoteOnly)"
          :key="item.id"
          class="card shared-entry"
          @click="emit('navigate', item.id)"
        >
          <Icon :name="item.icon" :size="24" /><span>{{ item.label }}</span
          ><Icon name="arrow" :size="18" />
        </button>
      </div>
      <div v-if="items.length === 1" class="notice">
        当前账号没有可用的业务读取权限。请在 220 原后台核对账号授权。
      </div>
    </template>

    <div v-if="!personal" class="notice shared-readonly" role="status">
      <Icon name="info" :size="20" />
      <div>
        <b>{{ quoteOnlyAvailable ? '报价与记录共用 220 数据' : '当前为共享查询模式' }}</b>
        <p>
          <template v-if="quoteOnlyAvailable">
            泰康普通车可在独立报价工作台发起纯报价；证件识别{{ ocrAvailable ? '已通过本地服务端代理接入，结果需人工核对' : '尚未配置' }}。此处只读历史记录不会重新报价。
          </template>
          <template v-else>
            新建报价和保存资料尚未开放。<template v-if="ocrAvailable">有权限的租户成员可在「证件识别」单独核对证件。</template>
          </template>
        </p>
      </div>
    </div>

    <div v-if="page !== 'dashboard'" class="card">
      <div v-if="page === 'shared-config' || page === 'shared-accounts'" class="notice">
        仅展示 220 已保存的配置状态，不读取或显示密钥，不执行登录检查。未出现在此接口中的百度 OCR
        等运行配置不据此判定为未配置。
      </div>
      <form v-if="entry?.filter" class="toolbar" @submit.prevent="reload(1)">
        <div class="search-input">
          <Icon name="search" :size="18" /><input
            v-model="search"
            :aria-label="entry.filterLabel"
            :placeholder="entry.filterLabel"
            maxlength="100"
          />
        </div>
        <button class="button primary" :disabled="busy">查询</button>
      </form>
      <div v-if="error" class="notice error" role="alert">{{ error }}</div>
      <div v-else-if="busy" class="shared-empty" role="status">
        <div class="spinner"></div>
        <p>正在读取 220 业务记录…</p>
      </div>
      <template v-else-if="data">
        <div v-if="data.partial" class="notice">
          上游部分数据源暂不可用；当前结果不代表全部业务记录。
        </div>
        <div v-if="data.items.length" class="table-wrap">
          <table>
            <thead>
              <tr>
                <th v-for="column in columns" :key="column">{{ column }}</th>
                <th v-if="!personal" class="right">查看</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, index) in data.items"
                :key="
                  row.recordId ||
                  row.quoteDraftId ||
                  row.id ||
                  row.customerId ||
                  row.vehicleId ||
                  index
                "
              >
                <td
                  v-for="(value, cell) in sharedCells(page, user, row)"
                  :key="cell"
                  :class="{
                    'shared-id':
                      cell === 0 &&
                      ['orders', 'quote', 'taikang-records', 'motorcycle-records'].includes(page),
                  }"
                >
                  {{ value }}
                </td>
                <td v-if="!personal" class="right">
                  <button v-if="canOpen(row)" class="button small" @click="open(row)">
                    查看详情</button
                  ><span v-else class="muted">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="shared-empty">
          <Icon name="file" :size="34" />
          <h2>暂无匹配记录</h2>
          <p>220 在当前账号权限及查询条件下返回了空列表。</p>
        </div>
        <Pagination :page="data.page" :total="data.total" :size="data.size" @change="reload" />
      </template>
    </div>

    <Modal v-if="!personal && selection" title="220 原始业务记录" wide @close="closeDetail">
      <div v-if="detailBusy" class="shared-empty" role="status">
        <div class="spinner"></div>
        <p>正在读取记录详情…</p>
      </div>
      <div v-else-if="detailError" class="notice error" role="alert">{{ detailError }}</div>
      <template v-else-if="detail">
        <dl class="shared-detail">
          <div v-for="(item, i) in detailFields" :key="i">
            <dt>{{ item.label }}</dt>
            <dd>{{ item.value }}</dd>
          </div>
        </dl>
        <h3 v-if="offers.length">保司回包金额</h3>
        <div v-if="offers.length" class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>保司 / 原单</th>
                <th>总保费</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="offer in offers" :key="offer.id">
                <td>{{ offer.name }}</td>
                <td>{{ offer.amount }}</td>
                <td>{{ offer.status }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="muted">仅展示已保存的业务记录；查看详情不会重新报价。</p>
      </template>
    </Modal>
  </section>
</template>

<style scoped>
.shared-workspace {
  font-size: 15px;
}
.shared-identity {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 26px;
  margin-bottom: 22px;
}
.shared-identity-icon {
  width: 62px;
  height: 62px;
  display: grid;
  place-items: center;
  border-radius: 18px;
  background: #eef4ff;
  color: #315cbd;
  flex-shrink: 0;
}
.shared-identity h2 {
  font-size: 23px;
  margin: 0 0 8px;
}
.shared-identity p {
  margin: 6px 0;
  line-height: 1.65;
}
.shared-entry-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 16px;
  margin-bottom: 24px;
}
.shared-entry {
  display: flex;
  align-items: center;
  padding: 22px;
  gap: 14px;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  color: inherit;
}
.shared-entry span {
  flex: 1;
}
.shared-entry:hover {
  border-color: #6e89ce;
  background: #f7f9ff;
}
.shared-readonly {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 22px;
  line-height: 1.65;
}
.shared-readonly > svg {
  flex-shrink: 0;
  margin-top: 3px;
}
.shared-readonly p {
  margin: 4px 0 0;
}
.shared-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 12px;
  padding: 50px 22px;
  text-align: center;
}
.shared-empty h2 {
  font-size: 19px;
  margin: 0;
}
.shared-empty p {
  margin: 0;
  color: #677286;
}
.shared-workspace table th,
.shared-workspace table td {
  font-size: 15px;
  line-height: 1.6;
}
.shared-id {
  max-width: 270px;
  overflow-wrap: anywhere;
}
.shared-detail {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px 26px;
  margin: 0 0 24px;
}
.shared-detail dt {
  color: #677286;
  margin-bottom: 7px;
}
.shared-detail dd {
  font-size: 16px;
  margin: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 640px) {
  .shared-detail {
    grid-template-columns: 1fr;
  }
  .shared-identity {
    align-items: flex-start;
    padding: 20px;
  }
}
</style>
