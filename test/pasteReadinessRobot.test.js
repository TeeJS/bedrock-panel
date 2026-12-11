'use strict';
// mediaKeys pasteReadiness() on the robotjs backend (Windows and macOS): it only reports, never
// prompts. 'unavailable' without robotjs; on macOS 'accessibility' until the grant is there.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMediaKeys } = require('../app/mediaKeys');

const robot = { keyTap() {} };

test('robotjs missing: unavailable on every platform', () => {
  for (const platform of ['win32', 'darwin']) {
    assert.deepEqual(createMediaKeys({ platform, robot: null }).pasteReadiness(), { ok: false, reason: 'unavailable' });
  }
});

test('Windows: ok whenever robotjs loaded (no Accessibility concept)', () => {
  assert.deepEqual(createMediaKeys({ platform: 'win32', robot, isTrusted: () => false }).pasteReadiness(), { ok: true });
});

test('macOS: accessibility until granted, then ok; never calls the prompting ensureTrusted', () => {
  let granted = false, prompts = 0;
  const keys = createMediaKeys({ platform: 'darwin', robot, isTrusted: () => granted, ensureTrusted: () => { prompts++; return granted; } });
  assert.deepEqual(keys.pasteReadiness(), { ok: false, reason: 'accessibility' });
  granted = true;
  assert.deepEqual(keys.pasteReadiness(), { ok: true });
  assert.equal(prompts, 0);
});

test('macOS: a throwing check counts as not granted', () => {
  assert.deepEqual(createMediaKeys({ platform: 'darwin', robot, isTrusted: () => { throw new Error('x'); } }).pasteReadiness(), { ok: false, reason: 'accessibility' });
});
