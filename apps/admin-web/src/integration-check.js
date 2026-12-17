// Only a server-saved configuration can be checked. Never forward form fields or display upstream text.
const inputs = { ai: '内置测试文本', ocr: '内置测试图' };
const notes = {
  VERIFIED: '本次测试通过。',
  NOT_CONFIGURED: '已保存的配置不完整，请先补齐并保存。',
  NOT_VERIFIED: '本次未通过验证，请核对已保存的服务地址、模型和密钥。',
  UNAVAILABLE: '本次未能完成测试，请稍后手动重试。',
};
export function unsavedIntegration(form = {}, saved = {}) {
  return (
    (form.provider || '') !== (saved.provider || '') ||
    (form.baseUrl || '') !== (saved.baseUrl || '') ||
    (form.model || '') !== (saved.model || '') ||
    !!form.apiKey ||
    !!form.secretKey ||
    !!form.clearApiKey
  );
}
export function createIntegrationCheck(kind, { context, confirm, post, setBusy, show }) {
  if (!Object.hasOwn(inputs, kind)) throw new Error('Unknown integration');
  const label = kind.toUpperCase();
  let epoch = 0,
    running = false,
    disposed = false;
  function invalidate() {
    epoch++;
    show(null);
  }
  function dispose() {
    disposed = true;
    epoch++;
  }
  async function run() {
    const { token, allowed } = context();
    if (disposed || running || !allowed || !token) return;
    const check = ++epoch;
    const current = () =>
      !disposed && epoch === check && context().allowed && context().token === token;
    if (
      !confirm(
        '测试已保存的 ' +
          label +
          ' 配置？只发送一份' +
          inputs[kind] +
          '，可能消耗一次模型调用；不发送客户资料，不向保险公司报价。',
      ) ||
      !current()
    )
      return;
    running = true;
    setBusy(true);
    show(null);
    try {
      const response = await post(
        '/settings/integrations/' + kind + '/check',
        {},
        { timeout: 120000 },
      );
      if (current()) {
        const status = Object.hasOwn(notes, response?.status) ? response.status : 'NOT_VERIFIED';
        show({ status, text: label + '：' + notes[status] });
      }
    } catch (e) {
      const reason =
        e?.status === 429
          ? '刚刚测试过，请等一分钟再手动测试。'
          : e?.status === 404 || e?.status === 405
            ? '当前后端没有提供此测试接口，请核对前后端版本。'
            : notes.UNAVAILABLE;
      if (current()) show({ status: 'UNAVAILABLE', text: label + '：' + reason });
    } finally {
      running = false;
      if (!disposed) setBusy(false);
    }
  }
  return { run, invalidate, dispose };
}
