<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import { get, post, session, saveSession } from './api.js';
import { menu, userRoleName } from './domain.js';
import {
  isShared220,
  isWorkbenchCustomer,
  sharedMenuForConfig,
  sharedName,
  sharedRole,
  restoreVerifiedSession,
} from './shared220.js';
import Icon from './components/Icon.vue';
import Login from './views/Login.vue';
const Dashboard = defineAsyncComponent(() => import('./views/Dashboard.vue'));
const QuoteDesk = defineAsyncComponent(() => import('./views/QuoteDesk.vue'));
const Orders = defineAsyncComponent(() => import('./views/Orders.vue'));
const Customers = defineAsyncComponent(() => import('./views/Customers.vue'));
const OrganizationUsers = defineAsyncComponent(() => import('./views/OrganizationUsers.vue'));
const Policies = defineAsyncComponent(() => import('./views/Policies.vue'));
const FinancePoints = defineAsyncComponent(() => import('./views/FinancePoints.vue'));
const SettingsAudit = defineAsyncComponent(() => import('./views/SettingsAudit.vue'));
const Shared220Workspace = defineAsyncComponent(() => import('./views/Shared220Workspace.vue'));
const Shared220TaikangQuote = defineAsyncComponent(() => import('./views/Shared220TaikangQuote.vue'));
const auth = ref(session()),
  config = ref({ mode: 'live', allowDemoLogin: false, assistantAvailable: false }),
  page = ref(location.hash.slice(1) || 'dashboard'),
  toast = ref(null),
  mobileMenu = ref(false),
  collapsedGroups = ref(
    new Set(
      menu
        .map((item) => item.group)
        .filter(
          (group) =>
            group !== (menu.find((item) => item.id === page.value)?.group || '总览') &&
            group !== '总览',
        ),
    ),
  ),
  panel = ref(null),
  bootError = ref(''),
  checking = ref(true);
let toastTimer;
const notify = (text, tone = 'success') => {
  toast.value = { text, tone };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), 6000);
};
const shared = computed(() => isShared220(config.value));
const personal = computed(() => shared.value && isWorkbenchCustomer(auth.value?.user));
const items = computed(() =>
  shared.value
    ? sharedMenuForConfig(auth.value?.user, config.value)
    : menu.filter((m) => m.roles.includes(auth.value?.user?.role)),
);
const userName = computed(() =>
  shared.value ? sharedName(auth.value?.user) : auth.value?.user?.name || '用户',
);
const userLabel = computed(() =>
  shared.value ? sharedRole(auth.value?.user) : userRoleName(auth.value?.user),
);
const current = computed(() => items.value.find((i) => i.id === page.value) || items.value[0]);
const navigationGroups = computed(() => {
  const groups = new Map();
  for (const item of items.value) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }
  return [...groups.entries()].map(([id, groupItems]) => ({
    id,
    items: groupItems,
    collapsed: groupItems.length > 1 && collapsedGroups.value.has(id),
  }));
});
const component = computed(() =>
  shared.value
    ? current.value?.id === 'taikang-quote' ? Shared220TaikangQuote : Shared220Workspace
    : {
        dashboard: Dashboard,
        quote: QuoteDesk,
        orders: Orders,
        customers: Customers,
        organizations: OrganizationUsers,
        users: OrganizationUsers,
        policies: Policies,
        finance: FinancePoints,
        points: FinancePoints,
        taikang: SettingsAudit,
        integrations: SettingsAudit,
        carriers: SettingsAudit,
        audit: SettingsAudit,
        account: SettingsAudit,
      }[current.value?.id],
);
function go(id) {
  page.value = id;
  const target = items.value.find((item) => item.id === id);
  if (target && collapsedGroups.value.has(target.group)) {
    const next = new Set(collapsedGroups.value);
    next.delete(target.group);
    collapsedGroups.value = next;
  }
  location.hash = id;
  mobileMenu.value = false;
}
function toggleGroup(id) {
  const next = new Set(collapsedGroups.value);
  next.has(id) ? next.delete(id) : next.add(id);
  collapsedGroups.value = next;
}
function loggedIn(value) {
  auth.value = value;
  saveSession(value);
  const fromQuoteLink = personal.value && location.hash === '#taikang-quote' &&
    items.value.some((item) => item.id === 'taikang-quote');
  go(fromQuoteLink ? 'taikang-quote' : 'dashboard');
  notify('登录成功，欢迎回来。');
}
function identityVerified(user) {
  if (!auth.value || !shared.value) return;
  auth.value = { ...auth.value, user };
  saveSession(auth.value);
}
async function logout() {
  try {
    await post('/auth/logout', {});
  } catch {}
  saveSession(null);
  auth.value = null;
}
function unauthorized() {
  auth.value = null;
  notify('登录已过期，请重新登录。', 'error');
}
function hashChanged() {
  page.value = location.hash.slice(1) || 'dashboard';
  const target = items.value.find((item) => item.id === page.value);
  if (target && collapsedGroups.value.has(target.group)) {
    const next = new Set(collapsedGroups.value);
    next.delete(target.group);
    collapsedGroups.value = next;
  }
}
async function connect() {
  checking.value = true;
  bootError.value = '';
  try {
    // Resolve the backend before using any stored identity. A failed upstream
    // connection must not silently open the old local workspace.
    config.value = await get('/public/config', { cacheTtl: 0 });
    auth.value = await restoreVerifiedSession(config.value, auth.value, () =>
      get('/auth/me', { cacheTtl: 0 }),
    );
    saveSession(auth.value);
  } catch (e) {
    saveSession(null);
    auth.value = null;
    if (e.status !== 401) bootError.value = e.message;
    notify(e.message, 'error');
  } finally {
    checking.value = false;
  }
}
onMounted(() => {
  window.addEventListener('tk:unauthorized', unauthorized);
  window.addEventListener('hashchange', hashChanged);
  connect();
});
onUnmounted(() => {
  clearTimeout(toastTimer);
  window.removeEventListener('tk:unauthorized', unauthorized);
  window.removeEventListener('hashchange', hashChanged);
});
const serviceUrl = import.meta.env.VITE_SERVICE_URL || 'http://localhost:5174';
</script>
<template>
  <div v-if="checking" class="boot-screen">
    <div class="spinner"></div>
    <p>正在连接翱翔车险工作台</p>
  </div>
  <div v-else-if="bootError" class="boot-screen">
    <h2>暂时无法连接工作台</h2>
    <p role="alert">{{ bootError }}</p>
    <button class="button primary" @click="connect">重新连接</button>
  </div>
  <Login v-else-if="!auth" :config="config" @login="loggedIn" />
  <div v-else-if="!items.length" class="boot-screen">
    <h2>{{ shared ? '此账号没有可用的管理权限' : '此账号没有管理端权限' }}</h2>
    <p v-if="shared">请联系 220 平台管理员核对当前账号的能力与组织范围。</p>
    <p v-else>客服请使用客服工作台，普通用户请使用小程序。</p>
    <a v-if="!shared" class="button primary" :href="serviceUrl">打开客服工作台</a
    ><button class="button" @click="logout">退出登录</button>
  </div>
  <div v-else class="app-shell">
    <div v-if="mobileMenu" class="sidebar-shade" @click="mobileMenu = false"></div>
    <aside class="sidebar" :class="{ open: mobileMenu }">
      <div class="brand">
        <div class="brand-icon"><Icon name="shield" :size="26" /></div>
        <div><strong>翱翔车险</strong><small>{{ personal ? '个人工作台' : '业务管理工作台' }}</small></div>
      </div>
      <div class="workspace-label">{{ personal ? '个人导航' : '管理导航' }}</div>
      <nav class="sidebar-nav" :aria-label="personal ? '个人导航' : '后台管理导航'">
        <section v-for="group in navigationGroups" :key="group.id" class="nav-group">
          <button
            v-if="group.items.length > 1"
            class="nav-group-toggle"
            :aria-expanded="!group.collapsed"
            :aria-controls="`nav-group-${group.items[0].id}`"
            @click="toggleGroup(group.id)"
          >
            <span>{{ group.id }}</span>
            <Icon name="chevron" :size="13" />
          </button>
          <div v-else class="nav-group-label">{{ group.id }}</div>
          <div
            v-show="!group.collapsed"
            :id="`nav-group-${group.items[0].id}`"
            class="nav-group-items"
          >
            <button
              v-for="item in group.items"
              :key="item.id"
              class="nav-link"
              :class="{ active: current?.id === item.id }"
              :aria-current="current?.id === item.id ? 'page' : undefined"
              @click="go(item.id)"
            >
              <Icon :name="item.icon" :size="18" /><span>{{ item.label }}</span>
              <span v-if="item.id === 'taikang'" class="tiny-tag">TK</span>
            </button>
          </div>
        </section>
      </nav>
      <div class="sidebar-bottom">
        <div class="channel-card">
          <span class="channel-dot"></span>
          <div>
            <b>{{ shared ? '220 共享业务系统' : '专属车险报价通道' }}</b
            ><small>{{ personal ? '仅显示本人记录' : shared ? '统一账号 · 原生组织权限' : '小程序业务独立运行' }}</small>
          </div>
        </div>
        <button class="logout-button" @click="logout">
          <Icon name="logout" :size="17" />安全退出
        </button>
      </div>
    </aside>
    <main class="main-shell">
      <header class="topbar">
        <div class="breadcrumb">
          <button
            class="icon-button mobile-toggle"
            aria-label="打开菜单"
            @click="mobileMenu = true"
          >
            <Icon name="menu" /></button
          ><span>{{ personal ? '我的业务' : '业务管理' }}</span><Icon name="chevron" :size="14" /><strong>{{
            current?.label
          }}</strong>
        </div>
        <div class="topbar-actions">
          <a v-if="!shared" :href="serviceUrl" class="text-link" target="_blank" rel="noopener"
            ><Icon name="headset" :size="16" />客服工作台</a
          ><span class="topbar-divider"></span>
          <div class="user-avatar">{{ userName.slice(0, 1) }}</div>
          <div class="user-info">
            <b>{{ userName }}</b
            ><span>{{ userLabel }}</span>
          </div>
        </div>
      </header>
      <div v-if="config.mode === 'demo'" class="demo-banner" role="status">
        <b>本地模拟数据</b>：报价、订单及办理状态仅用于流程检查，不代表真实保司核价或生产业务。
      </div>
      <div class="page-content">
        <component
          :is="component"
          :key="current.id"
          :page="current.id"
          :user="auth.user"
          :shared-config="shared ? config : undefined"
          :quote-only-available="Boolean(config.quoteOnlyAvailable)"
          :ocr-available="Boolean(config.ocrAvailable)"
          :document-evidence-available="Boolean(config.documentEvidenceAvailable)"
          :assistant-available="Boolean(config.assistantAvailable)"
          :mode="config.mode"
          :notify="notify"
          ref="panel"
          @navigate="go"
          @identity="identityVerified"
        />
      </div>
      <footer v-if="!personal" class="app-footer">
        <span>翱翔车险报价管理系统</span><span>仅限授权业务人员使用 · 数据按组织权限展示</span>
      </footer>
    </main>
  </div>
  <Transition name="toast"
    ><div v-if="toast" class="toast-message" :class="toast.tone" role="status">
      <Icon :name="toast.tone === 'error' ? 'info' : 'check'" :size="18" />{{ toast.text
      }}<button aria-label="关闭提示" @click="toast = null">×</button>
    </div></Transition
  >
</template>
