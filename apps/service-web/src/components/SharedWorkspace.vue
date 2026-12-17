<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { isWorkbenchCustomer, sharedName, sharedRole } from '../../../shared/shared220-auth.mjs';
import { get } from '../api.js';
import { servicePage, serviceReadPath, serviceTabs, workbenchQuoteLink } from '../sharedService.mjs';
import Icon from './Icon.vue';

const props = defineProps({ user: Object, config: Object, adminUrl: String });
const emit = defineEmits(['logout']);
const personal = computed(() => isWorkbenchCustomer(props.user));
const quoteLink = computed(() => workbenchQuoteLink(props.user, props.config, props.adminUrl));
const platform = computed(() => props.user?.principalType === 'PLATFORM_OPERATOR');
const tabs = computed(() => serviceTabs(props.user));
const view = ref(''), page = ref(1), query = ref(''), applied = ref('');
const result = ref(null), loading = ref(false), error = ref('');
const pageCount = computed(() => Math.max(1, Math.ceil((result.value?.total || 0) / 20)));
let active;

async function refresh() {
  active?.abort();
  result.value = null;
  error.value = '';
  if (!view.value) { loading.value = false; return; }
  const load = new AbortController();
  active = load;
  const viewId = view.value, pageNo = page.value;
  loading.value = true;
  try {
    const path = serviceReadPath(props.user, viewId, pageNo, applied.value);
    const raw = await get(path, { signal: load.signal });
    if (active !== load) return;
    const response = servicePage(viewId, raw, pageNo);
    if (pageNo > 1 && (pageNo - 1) * 20 >= response.total) {
      page.value = Math.max(1, Math.ceil(response.total / 20));
      return;
    }
    result.value = response;
  } catch (e) {
    if (active === load && !load.signal.aborted) error.value = e.message;
  } finally {
    if (active === load) loading.value = false;
  }
}
function switchTo(next) {
  if (next === view.value) return;
  query.value = '';
  applied.value = '';
  page.value = 1;
  view.value = next;
}
function search() {
  if (applied.value === query.value.trim() && page.value === 1) { void refresh(); return; }
  applied.value = query.value.trim();
  page.value = 1;
}
watch(tabs, (items) => {
  if (!items.some((item) => item.id === view.value)) switchTo(items[0]?.id || '');
}, { immediate: true });
watch([view, page, applied], refresh, { immediate: true });
onBeforeUnmount(() => { active?.abort(); active = null; });
</script>

<template>
  <div class="shared-service">
    <header class="service-topbar">
      <div>
        <h1>{{ personal ? '个人工作台' : '客服工作台' }} <span>220 共享</span></h1>
        <p v-if="personal">仅显示当前账号本人的业务记录</p>
        <p v-else-if="!platform">按当前租户与组织权限查询已有业务</p>
      </div>
      <div class="service-top-actions">
        <span class="service-presence">{{ sharedName(user) }} · {{ sharedRole(user) }}</span>
        <a v-if="quoteLink" class="button primary" :href="quoteLink" target="_blank" rel="noopener noreferrer">泰康普通车报价</a>
        <a v-if="adminUrl && !personal" class="button small" :href="adminUrl">管理端</a>
        <button type="button" class="button small" @click="emit('logout')"><Icon name="logout" :size="17" />退出</button>
      </div>
    </header>
    <main class="shared-main">
      <p v-if="!personal && !platform" class="shared-mode-note">当前为只读查询。接入、转接、发送消息和结束会话尚未对接。</p>
      <div v-if="platform" role="status">请前往管理端查看有权限的平台业务。</div>
      <div v-else-if="!tabs.length" role="status">当前账号没有可查询的客服业务。</div>
      <template v-else>
        <nav class="shared-tabs" :aria-label="personal ? '我的业务' : '共享客服查询'">
          <button v-for="tab in tabs" :key="tab.id" :class="{ primary: tab.id === view }"
            type="button" class="button" :aria-pressed="tab.id === view" @click="switchTo(tab.id)">{{ tab.label }}</button>
        </nav>
        <section class="shared-results" aria-label="查询结果" :aria-busy="loading">
          <div class="shared-actions">
            <form v-if="view === 'orders'" @submit.prevent="search">
              <label for="shared-order-query">单据搜索</label>
              <input id="shared-order-query" v-model="query" maxlength="120" placeholder="输入原业务编号或关键词" />
              <button type="submit" class="button small">查询</button>
            </form>
            <button type="button" class="button small" :disabled="loading" @click="refresh">刷新</button>
          </div>
          <p v-if="loading" role="status">正在读取 220…</p>
          <p v-else-if="error" role="alert">{{ error }}</p>
          <template v-else-if="result">
            <p v-if="result.partial" role="status">220 报告有渠道暂不可读，以下是已返回的记录。</p>
            <p v-if="!result.rows.length" role="status">没有符合条件的记录。</p>
            <div v-else class="shared-table-scroll">
              <table>
                <thead><tr><th v-for="column in result.cols" :key="column" scope="col">{{ column }}</th></tr></thead>
                <tbody><tr v-for="(row, index) in result.rows" :key="index">
                  <td v-for="(cell, column) in row" :key="column">{{ cell }}</td>
                </tr></tbody>
              </table>
            </div>
            <div class="shared-pages">
              <span>共 {{ result.total }} 条 · 第 {{ page }} / {{ pageCount }} 页</span>
              <button type="button" class="button small" :disabled="page <= 1" @click="page--">上一页</button>
              <button type="button" class="button small" :disabled="page >= pageCount" @click="page++">下一页</button>
            </div>
          </template>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.shared-service{min-height:100dvh;background:#f5f7fa}.shared-main{max-width:1250px;margin:0 auto;padding:24px}
.shared-mode-note{padding:12px 16px;border-radius:8px;background:#eef3f9;color:#334967;font-size:14px;margin:0 0 16px}
.shared-tabs,.shared-actions,.shared-pages,.shared-actions form{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.shared-tabs{margin-bottom:12px}.shared-results{padding:16px;border:1px solid #e3eaf1;border-radius:12px;background:#fff}
.shared-actions,.shared-pages{justify-content:space-between}.shared-actions{margin-bottom:12px}.shared-pages{margin-top:14px}
.shared-table-scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:11px 10px;border-bottom:1px solid #edf0f4}th{background:#f6f8fc;white-space:nowrap}
td{overflow-wrap:anywhere;min-width:105px}
@media(max-width:620px){.shared-main{padding:12px}.shared-results{padding:12px}.service-topbar{gap:10px;flex-wrap:wrap}}
</style>
