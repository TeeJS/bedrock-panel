'use strict';
// A microphone that fails during hands-free dictation comes with an "Open microphone settings"
// button on Windows and the Mac (the OS page that lets apps use the mic). Linux has no single
// page, so it gets the text alone. Fakes only: no Electron, no microphone, no desktop.
const test = require('node:test');
const assert = require('node:assert');
const { createHandsfree } = require('../app/lucidtypeHandsfree');
const M = require('../app/lucidtypeModes');

function rig(platform) {
  const calls = { bar: [], actions: [], cancelled: 0 };
  let cb = null;
  const hf = createHandsfree({
    platform,
    settings: () => ({ mode: 'raw', finish: 'cleanup', style: 'professional', customAvailable: false }),
    endpoints: () => ({ sttHost: 'h', sttPort: 1 }),
    capture: { canStartSession: () => true, startSession(c) { cb = c; return true; },
      stopSession: () => Promise.resolve(), cancelSession() { calls.cancelled++; } },
    transform: () => Promise.resolve(''),
    paste: () => Promise.resolve({ ok: true }),
    bar: { show: s => { calls.bar.push(s); return true; }, setState: s => calls.bar.push(s), setLevel() {}, hide() {} },
    onMessageAction: id => calls.actions.push(id),
    setTimeout: () => 0, clearTimeout() {},
  });
  return { hf, calls, cb: () => cb, last: () => calls.bar[calls.bar.length - 1] };
}

for (const platform of ['win32', 'darwin']) {
  test('mic failure on ' + platform + ': the message has the Open microphone settings button, and it works', () => {
    const r = rig(platform);
    r.hf.toggle();
    r.cb().onCaptureError('The microphone failed to open: denied');
    assert.strictEqual(r.last().message, 'The microphone failed to open: denied');
    assert.deepStrictEqual(r.last().messageAction, M.ACTIONS.micSettings);
    assert.strictEqual(r.calls.cancelled, 1, 'the dead recording is thrown away');
    r.hf.onBarAction({ type: 'message-action' });
    assert.deepStrictEqual(r.calls.actions, [M.ACTIONS.micSettings.id]);
    assert.ok(M.MIC_SETTINGS_URL[platform], 'there is a page to open');
  });
}

test('mic failure on Linux: text only, no button that leads nowhere', () => {
  const r = rig('linux');
  r.hf.toggle();
  r.cb().onCaptureError('The microphone failed to open: denied');
  assert.strictEqual(r.last().message, 'The microphone failed to open: denied');
  assert.ok(!r.last().messageAction);
});
