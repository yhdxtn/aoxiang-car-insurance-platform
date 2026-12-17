import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { personalPage } from '../../shared/shared220-personal.mjs';
import {
  isShared220,
  sameBackend,
  restoreVerifiedSession,
  sharedMenu,
  hasSharedCapability,
  canUseSharedTaikangQuote,
  canUseSharedOcr,
  sharedName,
  sharedRole,
  isWorkbenchCustomer,
  sharedListPath,
  sharedPage,
  sharedMoney,
  sharedColumns,
  sharedCells,
  sharedDetailPath,
  sharedDetailFields,
  sharedOffers,
  sharedLoginBody,
  validateSharedLogin,
} from '../src/shared220.js';

const platform = {
  principalType: 'PLATFORM_OPERATOR',
  platformCapabilities: ['PLATFORM_CONFIGURATION_VIEW'],
  roleAssignments: [],
};
const tenant = (caps, options = {}) => ({
  principalType: 'TENANT_USER',
  enabledFeatures: [
    'QUOTE_MANAGEMENT',
    'CUSTOMER_MANAGEMENT',
    'VEHICLE_MANAGEMENT',
    'ORGANIZATION_MANAGEMENT',
    'USER_MANAGEMENT',
  ],
  roleAssignments: caps.map((roleCode) => ({
    roleCode,
    scope: 'TENANT',
    includeDescendants: false,
  })),
  ...options,
});

test('共享登录只提交用户名和原样密码，登录响应不能降级为本地角色', async () => {
  const login = await readFile(new URL('../src/views/Login.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(login, /loginType|tenantCode|账号类型|租户代码/);
  assert.match(login, /sharedLoginBody\(username.value, password.value\)/);
  assert.match(login, /post\('\/auth\/login', body\)/);
  assert.throws(() => sharedLoginBody('   ', 'synthetic'), /用户名和密码/);
  assert.deepEqual(sharedLoginBody(' user-a ', ' synthetic '), {
    username: 'user-a',
    password: ' synthetic ',
  });
  assert.throws(() => validateSharedLogin({ token: 'local', user: { role: 'ADMIN' } }), /不匹配/);
  assert.doesNotThrow(() =>
    validateSharedLogin({ backendMode: 'shared220', token: 'handle', user: platform }),
  );
});

const customer = tenant(['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE', 'ADMIN_CUSTOMER_VIEW'], {
  workbenchCustomer: true, userId: 'u1', tenant: { id: 't1' }, username: 'own', displayName: '本人',
});

test('普通用户只查本人报价和订单，不从兼容角色或旧会话取得员工权限', async () => {
  const config = { backendMode: 'shared220' };
  const verified = await restoreVerifiedSession(config,
    { ...config, token: 'synthetic', user: platform }, async () => customer);
  assert.equal(isWorkbenchCustomer(verified.user), true);
  assert.equal(sharedName(verified.user), '本人');
  assert.equal(sharedName({ ...customer, displayName: ' ' }), 'own');
  assert.equal(sharedRole(verified.user), '普通用户');
  assert.deepEqual(sharedMenu(customer, true, true, true).map((item) => item.id),
    ['dashboard', 'myQuotes', 'myOrders']);
  assert.equal(hasSharedCapability(customer, 'ADMIN_QUOTE_OPERATE'), false);
  assert.equal(canUseSharedTaikangQuote(customer, true), false);
  assert.equal(canUseSharedOcr(customer, true), false);
  assert.equal(sharedListPath(customer, 'myQuotes', 1, 'tenantId=other'),
    '/shared220/admin/workbench/me/quote-records?page=0&size=20');
  assert.equal(sharedListPath(customer, 'myOrders', 2, 'userId=other'),
    '/shared220/admin/workbench/me/orders?page=1&size=20');
  assert.equal(sharedDetailPath(customer, 'myOrders', { id: 'other' }), null);
  assert.throws(() => sharedListPath(customer, 'myOrders', 0), /页码/);
  for (const page of ['quote', 'orders', 'customers', 'taikang-quote', 'users', 'shared-accounts']) {
    assert.throws(() => sharedListPath(customer, page), /读取权限/);
    assert.throws(() => sharedDetailPath(customer, page, {}), /读取权限/);
  }
  for (const malformed of [
    { ...customer, userId: '' }, { ...customer, tenant: {} },
    { ...platform, workbenchCustomer: true }, { ...customer, workbenchCustomer: 'true' },
  ]) {
    assert.throws(() => validateSharedLogin({ ...config, token: 'synthetic', user: malformed }), /不匹配/);
    assert.deepEqual(sharedMenu(malformed, true, true, true), []);
  }
  assert.throws(() => sharedListPath(platform, 'myOrders'), /读取权限/);
  assert.throws(() => sharedListPath(tenant(['ADMIN_QUOTE_VIEW']), 'myQuotes'), /读取权限/);
});

test('个人记录只投影尾号、版本、保司、状态和时间，错误页或旧员工记录不展示', () => {
  const row = { sourceId: 'private-123456', revision: 0, serviceCode: 'TK', insurerName: '测试渠道',
    status: 'QUOTED', occurredAt: '2026-12-15T00:00:00Z', extra: 'private' };
  const page = { items: [row], page: 0, size: 20, totalElements: 1 };
  const result = personalPage(page, 1);
  const cells = sharedCells('myQuotes', customer, result.items[0]);
  assert.equal(cells.length, sharedColumns('myQuotes', customer).length);
  assert.deepEqual(cells.slice(0, 4), ['…123456', '0', '测试渠道', '报价成功']);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.throws(() => personalPage(page, 2), /不兼容/);
  for (const invalid of [{ quoteDraftId: 'employee' }, { ...row, occurredAt: '' },
    { ...row, status: 'UNKNOWN' }, { ...row, revision: -1 }])
    assert.throws(() => personalPage({ ...page, items: [invalid] }, 1), /不兼容/);
});

test('共享模式只按明确配置启用；切换后端先丢弃旧 token，不向新后端发送', async () => {
  assert.equal(isShared220({ mode: 'live' }), false);
  assert.equal(isShared220({ backendMode: 'shared220' }), true);
  const config = { backendMode: 'shared220' };
  assert.equal(sameBackend(config, { token: 'old-local' }), false);
  let called = false;
  assert.equal(
    await restoreVerifiedSession(config, { token: 'old-local' }, async () => {
      called = true;
    }),
    null,
  );
  assert.equal(called, false);
  const saved = { token: 'shared-handle', backendMode: 'shared220', user: { role: 'ADMIN' } };
  const actual = await restoreVerifiedSession(config, saved, async () => platform);
  assert.deepEqual(actual.user, platform);
  assert.equal(actual.user.role, undefined);
  await assert.rejects(
    restoreVerifiedSession(config, saved, async () => ({ role: 'ADMIN' })),
    /不匹配/,
  );
  await assert.rejects(
    restoreVerifiedSession(config, saved, async () => {
      throw new Error('403');
    }),
    /403/,
  );
});

test('平台身份只得到平台单据；租户能力不能来自平台角色或本地 ADMIN', () => {
  assert.deepEqual(
    sharedMenu(platform).map((i) => i.id),
    ['dashboard', 'orders', 'shared-config', 'shared-accounts'],
  );
  assert.deepEqual(
    sharedMenu({ ...platform, platformCapabilities: [] }).map((i) => i.id),
    ['dashboard', 'orders'],
  );
  assert.deepEqual(sharedMenu({ role: 'ADMIN' }), []);
  assert.equal(hasSharedCapability(platform, 'ADMIN_QUOTE_VIEW'), false);
  assert.equal(hasSharedCapability(tenant([]), 'PLATFORM_CONFIGURATION_VIEW'), false);
  assert.deepEqual(
    sharedMenu(tenant([])).map((i) => i.id),
    ['dashboard'],
  );
  assert.throws(() => sharedListPath(platform, 'customers'), /读取权限/);
  assert.equal(
    sharedListPath(platform, 'orders'),
    '/shared220/admin/platform/orders?page=0&size=20',
  );
});

test('租户菜单尊重 feature、原生 capability、组织范围，不把组织权限提为全租户', () => {
  const user = tenant(['ADMIN_QUOTE_VIEW', 'ADMIN_CUSTOMER_VIEW']);
  assert.ok(sharedMenu(user).some((i) => i.id === 'orders'));
  assert.ok(sharedMenu(user).some((i) => i.id === 'customers'));
  const org = tenant([], {
    roleAssignments: [
      {
        roleCode: 'ADMIN_QUOTE_VIEW',
        scope: 'ORGANIZATION',
        organizationUnitId: 'org-1',
        includeDescendants: true,
      },
    ],
  });
  assert.equal(hasSharedCapability(org, 'ADMIN_QUOTE_VIEW'), true);
  assert.equal(hasSharedCapability(org, 'ADMIN_QUOTE_VIEW', true), false);
  assert.ok(sharedMenu(org).some((i) => i.id === 'quote'));
  assert.ok(!sharedMenu(org).some((i) => i.id === 'orders'));
  assert.deepEqual(
    sharedMenu({ ...user, enabledFeatures: [] }).map((i) => i.id),
    ['dashboard'],
  );
  assert.deepEqual(
    sharedMenu({ ...user, enabledFeatures: undefined }).map((i) => i.id),
    ['dashboard'],
  );
});

test('泰康网页报价只有共享配置显式启用且租户同时具备原生查看和操作权限时才出现', () => {
  const viewOnly = tenant(['ADMIN_QUOTE_VIEW']);
  const operator = tenant(['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE']);
  assert.equal(canUseSharedTaikangQuote(operator, false), false);
  assert.equal(canUseSharedTaikangQuote(viewOnly, true), false);
  assert.equal(canUseSharedTaikangQuote({ ...operator, enabledFeatures: [] }, true), false);
  assert.equal(canUseSharedTaikangQuote(platform, true), false);
  assert.equal(canUseSharedTaikangQuote(operator, true), true);
});

test('0-based 分页和原生参数被准确转换，数组端点不虚造分页 API', () => {
  const user = tenant(['ADMIN_QUOTE_VIEW', 'ADMIN_ORGANIZATION_MANAGE']);
  assert.equal(
    sharedListPath(user, 'quote', 2, ' 138&role=ADMIN '),
    '/shared220/admin/quotes?page=1&size=20&mobile=138%26role%3DADMIN',
  );
  assert.equal(sharedListPath(user, 'organizations', 3), '/shared220/admin/tenant/organizations');
  const page = sharedPage({
    items: [{ id: '1' }],
    page: 1,
    size: 20,
    totalElements: 21,
    totalPages: 2,
    sourceWarnings: [{ source: 'TK', message: 'not exposed' }],
  });
  assert.deepEqual(page, { items: [{ id: '1' }], page: 2, size: 20, total: 21, partial: true });
  assert.deepEqual(
    sharedPage(
      Array.from({ length: 22 }, (_, id) => ({ id })),
      true,
      2,
    ).items,
    [{ id: 20 }, { id: 21 }],
  );
  for (const bad of [
    null,
    {},
    { items: [], total: 0, page: 1, size: 20 },
    { items: [], page: -1, size: 20, totalElements: 0 },
  ])
    assert.throws(() => sharedPage(bad), /不兼容/);
});

test('平台订单使用原生业务字段，不拼出车牌或未返回的零元保费', () => {
  const cells = sharedCells('orders', platform, {
    businessId: 'business-1',
    tenantName: '合成租户',
    platformCode: 'TK',
    businessStage: 'READY',
    sourceGroupName: '合成群',
    sourceMemberName: '合成成员',
    requestedAt: '2026-12-10T00:00:00Z',
  });
  assert.equal(cells[0], 'business-1');
  assert.equal(cells[1], '合成租户');
  assert.ok(!sharedColumns('orders', platform).includes('保费金额'));
  assert.ok(!cells.includes('¥0.00'));
  for (const value of [null, undefined, '', ' ', false, {}, 'NaN', '-1'])
    assert.equal(sharedMoney(value), '未提供');
  assert.match(sharedMoney('0'), /0\.00/);
  assert.match(sharedMoney('123.45'), /123\.45/);
  assert.equal(sharedMoney('12', 'USD'), '12 USD');
});

test('详情保留平台三元业务键，车辆不能误用 customerId，原始敏感字段不会被展开', () => {
  assert.equal(
    sharedDetailPath(platform, 'orders', {
      tenantId: 't1',
      platformCode: 'TK',
      businessId: 'order/1',
    }),
    '/shared220/admin/platform/orders/t1/TK/order%2F1',
  );
  assert.throws(() => sharedDetailPath(platform, 'orders', { tenantId: 't1' }), /标识缺失/);
  const user = tenant(['ADMIN_VEHICLE_VIEW', 'ADMIN_QUOTE_VIEW']);
  assert.equal(
    sharedDetailPath(user, 'vehicles', { customerId: 'customer-1', vehicleId: 'vehicle-1' }),
    '/shared220/admin/vehicles/vehicle-1',
  );
  assert.equal(sharedDetailPath(user, 'orders', {}), null);
  const projected = sharedDetailFields(
    'orders',
    platform,
    { businessId: 'b1' },
    {
      fields: { NAME: '合成客户', API_KEY: 'not-for-ui', PASSWORD: 'not-for-ui' },
      business: { token: 'not-for-ui' },
      documents: [],
    },
  );
  assert.ok(JSON.stringify(projected).includes('合成客户'));
  assert.ok(!JSON.stringify(projected).includes('not-for-ui'));
  assert.equal(
    sharedOffers('quote', { offers: [{ id: 'o', insurerName: '测试', totalPremium: null }] })[0]
      .amount,
    '未提供',
  );
});

test('配置和账号只投影状态，绝不展示值、publicFields或任意密钥', () => {
  assert.equal(
    sharedListPath(platform, 'shared-config'),
    '/shared220/admin/platform/configuration',
  );
  assert.equal(
    sharedDetailPath(platform, 'shared-accounts', { id: 'account-1' }),
    '/shared220/admin/platform/quote-account-credentials/account-1',
  );
  assert.throws(
    () => sharedListPath({ ...platform, platformCapabilities: [] }, 'shared-config'),
    /读取权限/,
  );
  const cells = sharedCells('shared-config', platform, {
    displayName: '合成配置',
    category: 'AI',
    configured: true,
    valid: true,
    source: 'ENVIRONMENT',
    version: 2,
    effectiveValue: 'must-not-render',
    fingerprint: 'must-not-render',
  });
  assert.ok(cells.includes('已配置'));
  assert.ok(!cells.includes('must-not-render'));
  const fields = sharedDetailFields(
    'shared-accounts',
    platform,
    { accountCode: 'synthetic' },
    {
      secretConfigured: true,
      publicFields: { password: 'must-not-render', apiKey: 'must-not-render' },
      credentialVersion: 2,
    },
  );
  assert.match(JSON.stringify(fields), /已配置（不回显）/);
  assert.doesNotMatch(JSON.stringify(fields), /must-not-render/);
});

test('共享历史组件只读且明确缺口，无 retry、dispatch、核保支付或本地数据回退', async () => {
  const component = await readFile(
    new URL('../src/views/Shared220Workspace.vue', import.meta.url),
    'utf8',
  );
  assert.match(component, /import \{ get \} from '\.\.\/api\.js'/);
  assert.doesNotMatch(component, /\b(post|put|patch)\s*\(/);
  assert.doesNotMatch(
    component,
    /dispatch-now|\/retry|sensitive-view|download-grant|v-html|JSON\.stringify/,
  );
  assert.match(component, /新建报价和保存资料尚未开放/);
  assert.match(component, /cacheTtl: 0/);
  assert.match(component, /current !== generation/);
  assert.match(component, /detailGeneration/);
  const app = await readFile(new URL('../src/App.vue', import.meta.url), 'utf8');
  assert.match(app, /current\.value\?\.id === 'taikang-quote' \? Shared220TaikangQuote : Shared220Workspace/);
  assert.match(app, /restoreVerifiedSession/);
  assert.match(app, /v-else-if="bootError"/);
});

test('泰康共享OCR只走BFF代理并逐项人工采用，未启用时保留手工录入', async () => {
  const source = await readFile(new URL('../src/views/Shared220TaikangQuote.vue', import.meta.url), 'utf8');
  assert.match(source, /post\('\/shared220\/ocr'/);
  assert.match(source, /props\.ocrAvailable/);
  assert.match(source, /function adoptOcr\(row\)/);
  assert.match(source, /证件识别网关尚未接通/);
  assert.match(source, /fieldsSnapshot\(\)/);
  assert.doesNotMatch(source, /X-Gateway-Token|OCR_API_KEY|BAIDU_SECRET_KEY/);
});

test('报价停用时仅向有报价权限的 220 租户开放独立证件识别', () => {
  for (const capability of ['ADMIN_QUOTE_VIEW', 'ADMIN_QUOTE_OPERATE']) {
    const item = sharedMenu(tenant([capability]), false, true).find((row) => row.id === 'taikang-quote');
    assert.equal(item?.label, '证件识别');
    assert.equal(item?.quoteOnly, false);
  }
  assert.equal(sharedMenu(platform, false, true).some((row) => row.id === 'taikang-quote'), false);
  assert.equal(sharedMenu(tenant(['ADMIN_QUOTE_VIEW'], { enabledFeatures: [] }), false, true)
    .some((row) => row.id === 'taikang-quote'), false);
});

test('泰康共享报价页只访问严格 quote-only 契约，先确认建原单，再确认目录报价，不提供核保支付', async () => {
  const component = await readFile(new URL('../src/views/Shared220TaikangQuote.vue', import.meta.url), 'utf8');
  assert.match(component, /canUseSharedTaikangQuote/);
  assert.match(component, /quote-only\/taikang\/web-quotes/);
  assert.match(component, /confirmSupplierOriginalOrder: true/);
  assert.match(component, /开始报价准备（会创建保司原单）/);
  assert.match(component, /确认目录并提交泰康报价/);
  assert.match(component, /expectedVersion: Number\(detail\.value\.version\)/);
  assert.match(component, /独立泰康报价/);
  assert.match(component, /当前原单与报价记录保持只读/);
  assert.match(component, /!detail\.value && !busy\.value && !uncertain\.value/);
  assert.match(component, /<section v-if="!detail" class="card shared-quote-form">/);
  assert.match(component, /enabled && !detail/);
  assert.match(component, /idempotency/);
  assert.match(component, /不计算保费、不核保、不支付或出单/);
  assert.doesNotMatch(component, /\/payment|\/proposal|underwrite|issuePolicy/);
  assert.doesNotMatch(component, /FormData|uploadAttachment|QuoteImage/);
});

test('共享 AI 建议只使用枚举场景并显示固定免责声明', async () => {
  assert.equal(sharedMenu(tenant(['ADMIN_QUOTE_VIEW']), false, false, true)
    .find((row) => row.id === 'taikang-quote')?.label, 'AI辅助建议');
  assert.equal(sharedMenu(platform, false, false, true).some((row) => row.id === 'taikang-quote'), false);
  const component = await readFile(new URL('../src/views/Shared220TaikangQuote.vue', import.meta.url), 'utf8');
  assert.match(component, /shared220\/assistant/);
  assert.match(component, /vehicleType:vehicleType\.value,topic:assistantTopic\.value/);
  assert.match(component, /assistantResult\.notice/);
  assert.doesNotMatch(component, /post\('\/shared220\/assistant',[^)]*(idNumber|licenseNo|vin|imageBase64)/);
});
