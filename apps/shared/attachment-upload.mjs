// XHR exposes upload byte counts; fetch does not. Only the server's 2xx receipt
// (with a file id), not the last progress event, confirms a file was stored.
export function uploadAttachment(
  api,
  sid,
  file,
  onProgress,
  { timeout = 90000, signal } = {},
) {
  const owner = api.session()?.token;
  const fail = (message, status, code, fields) =>
    new api.ApiError(message, status, code, fields);
  if (!owner) return Promise.reject(fail("请先登录。", 401, "UNAUTHORIZED"));
  if (signal?.aborted)
    return Promise.reject(fail("上传已取消。", 0, "ABORTED"));
  api.invalidateCache?.();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = (fn, value) => {
      signal?.removeEventListener("abort", abort);
      fn(value);
    };
    xhr.upload.onprogress = (event) => {
      if (api.session()?.token !== owner) return;
      const known =
        event.lengthComputable &&
        Number.isFinite(event.total) &&
        event.total > 0 &&
        Number.isFinite(event.loaded);
      onProgress?.(
        known
          ? Math.max(
              0,
              Math.min(100, Math.floor((event.loaded * 100) / event.total)),
            )
          : null,
      );
    };
    xhr.onload = () => {
      if (api.session()?.token !== owner)
        return finish(
          reject,
          fail("登录状态已变化，请重新查看会话。", 0, "AUTH_CHANGED"),
        );
      const status = xhr.status;
      let body;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* A proxy may return HTML. */
      }
      if (status === 401) {
        api.saveSession(null);
        window.dispatchEvent(new Event("tk:unauthorized"));
      }
      if (status < 200 || status >= 300)
        return finish(
          reject,
          fail(
            body?.message || `上传未获确认（${status}），请刷新会话核对。`,
            status,
            body?.code,
            body?.fieldErrors,
          ),
        );
      if (!body?.id)
        return finish(
          reject,
          fail(
            "未收到有效上传回执，请先刷新会话核对，不要重复上传。",
            status,
            "UPLOAD_UNKNOWN",
          ),
        );
      finish(resolve, body);
    };
    xhr.onerror = () =>
      finish(
        reject,
        fail(
          "网络连接失败，请先刷新会话核对，不要重复上传。",
          0,
          "NETWORK_ERROR",
        ),
      );
    xhr.ontimeout = () =>
      finish(
        reject,
        fail("上传超时，请先刷新会话核对，不要重复上传。", 0, "TIMEOUT"),
      );
    xhr.onabort = () =>
      finish(reject, fail("上传已取消，请先刷新会话核对。", 0, "ABORTED"));
    try {
      xhr.open(
        "POST",
        api.API_BASE + "/sessions/" + encodeURIComponent(sid) + "/files",
      );
      xhr.timeout = timeout;
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader("Authorization", "Bearer " + owner);
      const form = new FormData();
      form.append("file", file);
      form.append("documentType", "AUTO");
      form.append("source", "WEB");
      signal?.addEventListener("abort", abort, { once: true });
      xhr.send(form); // Browser supplies the multipart boundary. No automatic resend.
    } catch {
      finish(
        reject,
        fail("无法发起上传，请检查浏览器连接。", 0, "NETWORK_ERROR"),
      );
    }
  });
}

export async function attachAndRecognize({
  upload,
  attach,
  recognize,
  update,
  current,
}) {
  const report = (text) => {
    if (current()) update(text);
  };
  report("正在上传资料…");
  let saved;
  try {
    saved = await upload((p) =>
      report(
        p == null
          ? "正在上传资料…"
          : p === 100
            ? "已传输 100%，等待服务器确认…"
            : `正在上传资料 ${p}%`,
      ),
    );
  } catch (e) {
    report(e.message);
    return { status: "UPLOAD_FAILED", error: e };
  }
  if (!current()) return { status: "STALE" };
  report("资料已上传，正在关联会话…");
  try {
    await attach(saved.id);
  } catch {
    report("资料已上传，但会话关联未确认。请刷新会话核对，不要重复上传。");
    return { status: "ATTACH_UNKNOWN", fileId: saved.id };
  }
  if (!current()) return { status: "STALE", fileId: saved.id };
  report("资料已上传，正在识别…");
  try {
    const result = await recognize(saved.id);
    report(
      result === "ready"
        ? "资料已上传并识别，请人工核对。"
        : "资料已上传，未能完成自动识别。请手动核对，无需重传。",
    );
    return {
      status: result === "ready" ? "RECOGNIZED" : "MANUAL",
      fileId: saved.id,
    };
  } catch {
    report("资料已上传，识别未完成。请手动核对，无需重传。");
    return { status: "MANUAL", fileId: saved.id };
  }
}
