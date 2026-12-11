'use strict';
// Linux paste readiness: the hands-free bar asks this before pasting so a missing /dev/uinput shows
// as a message instead of a silent no-op. Uses an injected input stub, so nothing touches /dev/uinput.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMediaKeys } = require('../app/mediaKeys');

function keysWith(stub) {
  return createMediaKeys({ platform: 'linux', linuxInput: stub, log: () => {} });
}

test('paste is ready while the virtual keyboard has not failed', () => {
  assert.deepEqual(keysWith({ available: () => true }).pasteReadiness(), { ok: true });
});

test('a helper that refused the job reports uinput, not ok', () => {
  assert.deepEqual(keysWith({ available: () => false }).pasteReadiness(), { ok: false, reason: 'uinput' });
});

test('readiness follows the helper: it flips once a permanent failure is recorded', () => {
  let failed = false;
  const mk = keysWith({ available: () => !failed });
  assert.equal(mk.pasteReadiness().ok, true);
  failed = true;
  assert.deepEqual(mk.pasteReadiness(), { ok: false, reason: 'uinput' });
});

test('asking does not send a key or start the helper', () => {
  let calls = 0;
  const stub = { available: () => true, tap() { calls++; return true; }, warmUp() { calls++; } };
  keysWith(stub).pasteReadiness();
  assert.equal(calls, 0);
});
