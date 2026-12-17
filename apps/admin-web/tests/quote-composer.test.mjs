import test from 'node:test';
import assert from 'node:assert/strict';
import { submitComposerOnEnter } from '../../shared/quote-composer.mjs';

function keyEvent(overrides = {}) {
  return {
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 13,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    ...overrides,
  };
}

test('plain Enter submits the composer and prevents a newline', () => {
  const event = keyEvent();
  let submitted = 0;

  assert.equal(
    submitComposerOnEnter(event, () => submitted++),
    true,
  );
  assert.equal(event.prevented, true);
  assert.equal(submitted, 1);
});

test('Shift+Enter and IME confirmation keep their native behavior', () => {
  for (const overrides of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
    const event = keyEvent(overrides);
    let submitted = 0;

    assert.equal(
      submitComposerOnEnter(event, () => submitted++),
      false,
    );
    assert.equal(event.prevented, false);
    assert.equal(submitted, 0);
  }
});

test('Ctrl+Enter submits while Alt+Enter and Meta+Enter do not', () => {
  const control = keyEvent({ ctrlKey: true });
  const alternate = keyEvent({ altKey: true });
  const meta = keyEvent({ metaKey: true });
  let submitted = 0;

  assert.equal(
    submitComposerOnEnter(control, () => submitted++),
    true,
  );
  assert.equal(
    submitComposerOnEnter(alternate, () => submitted++),
    false,
  );
  assert.equal(
    submitComposerOnEnter(meta, () => submitted++),
    false,
  );
  assert.equal(submitted, 1);
});
