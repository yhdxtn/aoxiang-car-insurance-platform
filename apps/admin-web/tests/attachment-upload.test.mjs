import test from 'node:test';
import assert from 'node:assert/strict';
import { attachAndRecognize, uploadAttachment } from '../../shared/attachment-upload.mjs';

function fixture() {
  const f = { token: 'test-only', sent: 0, expired: 0, phases: [] };
  globalThis.window = new EventTarget();
  window.addEventListener('tk:unauthorized', () => f.expired++);
  globalThis.XMLHttpRequest = class {
    constructor() {
      this.upload = {};
      this.headers = {};
      f.xhr = this;
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    send(body) {
      this.body = body;
      f.sent++;
    }
    abort() {
      this.onabort();
    }
  };
  const api = {
    API_BASE: '/api/v1',
    session: () => ({ token: f.token }),
    saveSession: () => {
      f.token = null;
    },
    ApiError: class extends Error {
      constructor(m, s, c) {
        super(m);
        this.status = s;
        this.code = c;
      }
    },
  };
  f.start = (options) =>
    uploadAttachment(
      api,
      'synthetic',
      new Blob(['qa'], { type: 'image/png' }),
      (p) => f.phases.push(p),
      options,
    );
  f.done = (status, data) => {
    f.xhr.status = status;
    f.xhr.responseText = JSON.stringify(data);
    f.xhr.onload();
  };
  return f;
}
test('XHR发送一次、进度为实际字节；未知总量不报百分比，传完不等于服务端确认', async () => {
  const f = fixture(),
    p = f.start();
  let settled = false;
  p.then(() => {
    settled = true;
  });
  assert.equal(f.xhr.url, '/api/v1/sessions/synthetic/files');
  assert.equal(f.xhr.headers.Authorization, 'Bearer test-only');
  assert.equal(f.xhr.headers['Content-Type'], undefined);
  assert.equal(f.xhr.body.get('source'), 'WEB');
  assert.equal(f.xhr.body.get('documentType'), 'AUTO');
  f.xhr.upload.onprogress({ lengthComputable: false, loaded: 5, total: 0 });
  f.xhr.upload.onprogress({ lengthComputable: true, loaded: 2, total: 8 });
  f.xhr.upload.onprogress({ lengthComputable: true, loaded: 8, total: 8 });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(f.phases, [null, 25, 100]);
  f.done(201, { id: 'test-file' });
  assert.deepEqual(await p, { id: 'test-file' });
  assert.equal(f.sent, 1);
});
test('401精确过期、延迟401不清空新账号；超时/取消/坏回执不重传', async () => {
  let f = fixture(),
    p = f.start();
  f.done(401, { code: 'UNAUTHORIZED' });
  await assert.rejects(p, { status: 401 });
  assert.equal(f.expired, 1);
  f = fixture();
  p = f.start();
  f.token = 'new';
  f.done(401, {});
  await assert.rejects(p, { code: 'AUTH_CHANGED' });
  assert.equal(f.token, 'new');
  assert.equal(f.expired, 0);
  f = fixture();
  p = f.start();
  f.xhr.ontimeout();
  await assert.rejects(p, { code: 'TIMEOUT' });
  assert.equal(f.sent, 1);
  f = fixture();
  const controller = new AbortController();
  p = f.start({ signal: controller.signal });
  controller.abort();
  await assert.rejects(p, { code: 'ABORTED' });
  assert.equal(f.sent, 1);
  f = fixture();
  p = f.start();
  f.done(200, {});
  await assert.rejects(p, { code: 'UPLOAD_UNKNOWN' });
  assert.equal(f.sent, 1);
});
test('两端共用：回执、消息关联、识别失败分开，不因识别失败重传文件', async () => {
  for (const stage of ['upload', 'attach', 'ocr', 'manual', 'ok']) {
    const phases = [],
      calls = [];
    const result = await attachAndRecognize({
      current: () => true,
      update: (s) => phases.push(s),
      upload: async (progress) => {
        calls.push('file');
        progress(null);
        progress(39);
        progress(100);
        if (stage === 'upload') throw Error('上传未确认');
        return { id: 'qa' };
      },
      attach: async (id) => {
        assert.equal(id, 'qa');
        calls.push('attach');
        if (stage === 'attach') throw Error('503');
      },
      recognize: async (id) => {
        assert.equal(id, 'qa');
        calls.push('ocr');
        if (stage === 'ocr') throw Error('timeout');
        return stage === 'manual' ? 'manual' : 'ready';
      },
    });
    assert.equal(calls.filter((x) => x === 'file').length, 1);
    assert.ok(phases.includes('正在上传资料 39%'));
    assert.ok(phases.includes('已传输 100%，等待服务器确认…'));
    assert.match(
      phases.at(-1),
      stage === 'upload'
        ? /上传未确认/
        : stage === 'attach'
          ? /已上传.*关联未确认/
          : stage === 'ok'
            ? /已上传并识别/
            : /已上传.*识别.*无需重传/,
    );
    assert.equal(calls.includes('ocr'), !['upload', 'attach'].includes(stage));
    assert.equal(
      result.status,
      stage === 'upload'
        ? 'UPLOAD_FAILED'
        : stage === 'attach'
          ? 'ATTACH_UNKNOWN'
          : stage === 'ok'
            ? 'RECOGNIZED'
            : 'MANUAL',
    );
  }
});
