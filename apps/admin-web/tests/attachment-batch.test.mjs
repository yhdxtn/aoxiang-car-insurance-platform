import test from 'node:test';
import assert from 'node:assert/strict';
import { sendAttachmentBatch } from '../../shared/attachment-batch.mjs';

test('a multi-image send is sequential and continues after OCR asks for manual review', async () => {
  const order = [];
  const result = await sendAttachmentBatch(['front.png', 'back.png', 'id.png'], async (file) => {
    order.push(file);
    return { status: file === 'back.png' ? 'MANUAL' : 'RECOGNIZED' };
  });
  assert.deepEqual(order, ['front.png', 'back.png', 'id.png']);
  assert.deepEqual(result, { status: 'SENT', sent: 3, remaining: [] });
});

test('uncertain upload stops the batch and returns only untouched files for a later send', async () => {
  const attempted = [];
  const files = ['one.png', 'two.png', 'three.png'];
  const result = await sendAttachmentBatch(files, async (file) => {
    attempted.push(file);
    return { status: file === 'two.png' ? 'ATTACH_UNKNOWN' : 'RECOGNIZED' };
  });
  assert.deepEqual(attempted, ['one.png', 'two.png']);
  assert.equal(result.status, 'ATTACH_UNKNOWN');
  assert.equal(result.sent, 1);
  assert.equal(result.failedIndex, 1);
  assert.deepEqual(result.remaining, ['three.png']);
});
