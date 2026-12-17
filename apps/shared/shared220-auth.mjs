// Native 220 identity is kept separate from standalone ADMIN/SERVICE roles.
export const isShared220 = (config) => config?.backendMode === 'shared220';
const hasId = (id) => typeof id === 'string' && !!id.trim();
export const isWorkbenchCustomer = (user) =>
  user?.workbenchCustomer === true && user.principalType === 'TENANT_USER' &&
  hasId(user.userId) && hasId(user.tenant?.id);
export const isSharedPrincipal = (user) =>
  isWorkbenchCustomer(user) ||
  ((user?.workbenchCustomer === undefined || user.workbenchCustomer === false) &&
    ['PLATFORM_OPERATOR', 'TENANT_USER'].includes(user?.principalType));
export const sharedName = (user) =>
  [user?.displayName, user?.username].find(hasId)?.trim() || '已登录用户';
export const sharedRole = (user) =>
  isWorkbenchCustomer(user) ? '普通用户' :
    user?.principalType === 'PLATFORM_OPERATOR' ? '平台操作员' : '租户成员';

export function sharedLoginBody(username, password) {
  if (!hasId(username) || !hasId(password)) throw new Error('请输入用户名和密码。');
  return { username: username.trim(), password };
}

export function validateSharedLogin(result) {
  if (result?.backendMode !== 'shared220' || !result.token || !isSharedPrincipal(result.user))
    throw new Error('登录响应与共享服务不匹配，请重新连接。');
  return result;
}

export function sameBackend(config, saved) {
  return !!saved?.token &&
    (saved.backendMode || 'standalone') === (config?.backendMode || 'standalone');
}

export async function restoreVerifiedSession(config, saved, loadIdentity) {
  if (!sameBackend(config, saved)) return null;
  const user = await loadIdentity();
  if (!user || (isShared220(config) && !isSharedPrincipal(user)))
    throw new Error('登录身份与当前服务不匹配，请重新登录。');
  return { ...saved, user };
}

export function hasSharedCapability(user, code, tenantOnly = false) {
  if (!isSharedPrincipal(user) || isWorkbenchCustomer(user)) return false;
  if (user?.principalType === 'PLATFORM_OPERATOR')
    return Array.isArray(user.platformCapabilities) && user.platformCapabilities.includes(code);
  if (user?.principalType !== 'TENANT_USER' || !Array.isArray(user.roleAssignments)) return false;
  return user.roleAssignments.some(
    (a) =>
      a?.roleCode === code &&
      ['TENANT', 'ORGANIZATION'].includes(a.scope) &&
      (a.scope !== 'ORGANIZATION' || !!a.organizationUnitId) &&
      (!tenantOnly || a.scope === 'TENANT'),
  );
}
