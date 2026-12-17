import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { canEnterSharedService, serviceTabs, serviceReadPath, servicePage, workbenchQuoteLink } from '../src/sharedService.mjs';
import { restoreVerifiedSession } from '../../shared/shared220-auth.mjs';

const basic = {
  principalType: 'TENANT_USER', enabledFeatures: ['QUOTE_MANAGEMENT', 'WECOM_BUSINESS'],
  roleAssignments: [{ roleCode: 'ADMIN_QUOTE_VIEW', scope: 'ORGANIZATION', organizationUnitId: 'branch-a' }],
};
const tenantManager = { ...basic, roleAssignments: [
  { roleCode: 'ADMIN_QUOTE_OPERATE', scope: 'TENANT' }, { roleCode: 'ADMIN_ACCESS_MANAGE', scope: 'TENANT' },
] };

test('unified service login takes only username and password; platform has no service reads', async () => {
  const login = await readFile(new URL('../src/components/Login.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(login, /loginType|tenantCode|租户代码|账号类型/);
  assert.match(login, /post\('\/auth\/login', shared.value/);
  assert.match(login, /sharedLoginBody\(username.value, password.value\)/);
  const platform = { ...tenantManager, principalType: 'PLATFORM_OPERATOR' };
  assert.equal(canEnterSharedService(platform), true);
  assert.deepEqual(serviceTabs(platform), []);
  assert.throws(() => serviceReadPath(platform, 'orders'));
  assert.equal(canEnterSharedService({ role: 'ADMIN' }), false);
});

test('workbench customer is limited to the two personal lists even with stale administrator roles', () => {
  const user = { ...tenantManager, userId: 'u1', tenant: { id: 't1' }, workbenchCustomer: true };
  assert.equal(canEnterSharedService({ ...user, roleAssignments: [], enabledFeatures: [] }), true);
  assert.deepEqual(serviceTabs(user).map(({ id }) => id), ['myQuotes', 'myOrders']);
  assert.equal(serviceReadPath(user, 'myQuotes', 1, '&tenantId=other'),
    '/shared220/admin/workbench/me/quote-records?page=0&size=20');
  assert.equal(serviceReadPath(user, 'myOrders', 3, '&userId=other'),
    '/shared220/admin/workbench/me/orders?page=2&size=20');
  for (const view of ['quotes', 'orders', 'conversations', 'myOrders/export'])
    assert.throws(() => serviceReadPath(user, view));
  assert.throws(() => serviceReadPath(tenantManager, 'myOrders'));
  assert.equal(canEnterSharedService({ ...user, tenant: null }), false);
  const row = { sourceId: 'private-123456', revision: 1, insurerCode: 'TK', status: 'ISSUED',
    occurredAt: '2026-12-15T00:00:00Z', customerName: 'private' };
  const page = servicePage('myOrders', { items: [row], page: 0, size: 20, totalElements: 1 }, 1);
  assert.deepEqual(page.rows[0].slice(0, 4), ['…123456', '1', 'TK', '已出单']);
  assert.doesNotMatch(JSON.stringify(page), /private/);
});

test('个人单交入口只打开管理工作台固定路由，不传身份或令牌，不改变客服查询范围', async () => {
  const user = { ...tenantManager, userId: 'u1', tenant: { id: 't1' }, workbenchCustomer: true };
  const flags = { backendMode: 'shared220', miniContract: 'shared220-v1',
    quoteOnlyAvailable: true, readOnly: false, workbenchQuoteAvailable: true };
  const url = 'http://127.0.0.1:5173';
  assert.equal(workbenchQuoteLink(user, flags, url), url + '/#taikang-quote');
  assert.equal(workbenchQuoteLink(user, flags, 'https://example.test/admin/#other'),
    'https://example.test/admin/#taikang-quote');
  for (const bad of [url + '/?userId=other', 'http://example.test/', 'javascript:alert(1)', ''])
    assert.equal(workbenchQuoteLink(user, flags, bad), '');
  for (const key of Object.keys(flags)) assert.equal(workbenchQuoteLink(user, { ...flags, [key]: undefined }, url), '');
  assert.equal(workbenchQuoteLink(tenantManager, flags, url), '');
  assert.match(serviceTabs(user).find(({ id }) => id === 'myOrders').label, /近90日/);
  assert.throws(() => serviceReadPath(user, 'taikang-quote'));
  const workspace = await readFile(new URL('../src/components/SharedWorkspace.vue', import.meta.url), 'utf8');
  assert.match(workspace, /:href="quoteLink" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(workspace, /sessionStorage|localStorage|post\(/);
});

test('organization roles can list native quotes but cannot open tenant-wide orders or groups', () => {
  assert.deepEqual(serviceTabs(basic).map(({ id }) => id), ['quotes']);
  assert.equal(serviceReadPath(basic, 'quotes', 2), '/shared220/admin/quotes?page=1&size=20');
  for (const view of ['orders', 'conversations']) assert.throws(() => serviceReadPath(basic, view));
  assert.deepEqual(serviceTabs({ role: 'ADMIN' }), []);
  assert.deepEqual(serviceTabs({ ...tenantManager, enabledFeatures: [] }), []);
});

test('tenant-level permissions preserve native pagination and allowlisted queries', () => {
  assert.deepEqual(serviceTabs(tenantManager).map(({ id }) => id), ['quotes', 'orders', 'conversations']);
  assert.equal(serviceReadPath(tenantManager, 'orders', 1, 'business-a&tenantId=tenant-b'),
    '/shared220/admin/tenant/order-query/records?page=0&size=20&keyword=business-a%26tenantId%3Dtenant-b');
  assert.equal(serviceReadPath(tenantManager, 'conversations'), '/shared220/admin/tenant/wecom/conversations');
  assert.throws(() => serviceReadPath(tenantManager, 'conversations/enable'));
});

test('service table shows real references and masks customer names without inventing status', () => {
  const page = servicePage('orders', { page: 0, size: 20, totalElements: 1,
    sourceWarnings: [{ source: 'fixture' }],
    items: [{ recordId: 'business-unique', maskedCustomerName: '张*', customerName: 'unmasked', businessStage: 'UNKNOWN' }],
  }, 1);
  assert.equal(page.partial, true);
  assert.deepEqual(page.rows[0], ['business-unique', '—', '张*', '—', '结果待核实', '—']);
  assert.throws(() => servicePage('orders', { page: 2, size: 20, totalElements: 1, items: [] }, 1));
  assert.throws(() => servicePage('conversations', { items: [] }, 1));
});

test('restore only reads the identity when the stored bearer belongs to the same mode', async () => {
  const config = { backendMode: 'shared220', mode: 'live' };
  assert.equal(await restoreVerifiedSession(config, { token: 'old-standalone' },
    () => { throw new Error('must not contact backend'); }), null);
  const verified = await restoreVerifiedSession(config, { token: 'shared', backendMode: 'shared220' },
    async () => basic);
  assert.deepEqual(serviceTabs(verified.user).map(({ id }) => id), ['quotes']);
});
