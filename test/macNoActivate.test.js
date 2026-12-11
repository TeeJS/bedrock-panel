'use strict';
// app/macNoActivate.js with an injected addon: a no-op off macOS, true only when the native call
// worked, and every failure logged once (the bar still works, a click just activates the app).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMacNoActivate } = require('../app/macNoActivate');

const win = { getNativeWindowHandle: () => Buffer.alloc(8) };

test('off macOS: false, and the addon is never loaded', () => {
  let loads = 0;
  const m = createMacNoActivate({ platform: 'win32', log: () => {}, load: () => { loads++; return {}; } });
  assert.equal(m.preventActivation(win), false);
  assert.equal(loads, 0);
});

test('macOS with the addon: true when the call reports ok, handle passed through', () => {
  let seen = null;
  const m = createMacNoActivate({ platform: 'darwin', log: () => {}, load: () => ({ preventActivation: h => { seen = h; return 'ok'; } }) });
  assert.equal(m.preventActivation(win), true);
  assert.ok(Buffer.isBuffer(seen));
});

test('missing addon: false, logged once, loaded once', () => {
  const logs = []; let loads = 0;
  const m = createMacNoActivate({ platform: 'darwin', log: s => logs.push(s), load: () => { loads++; throw new Error('not built'); } });
  assert.equal(m.preventActivation(win), false);
  assert.equal(m.preventActivation(win), false);
  assert.equal(loads, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /addon unavailable/);
});

test('no private method / no window / a throw: false, each logged once', () => {
  for (const [result, pattern] of [['no-method', /_setPreventsActivation/], ['no-window', /no NSWindow/]]) {
    const logs = [];
    const m = createMacNoActivate({ platform: 'darwin', log: s => logs.push(s), load: () => ({ preventActivation: () => result }) });
    assert.equal(m.preventActivation(win), false);
    assert.equal(m.preventActivation(win), false);
    assert.equal(logs.length, 1);
    assert.match(logs[0], pattern);
  }
  const logs = [];
  const m = createMacNoActivate({ platform: 'darwin', log: s => logs.push(s), load: () => ({ preventActivation: () => { throw new Error('boom'); } }) });
  assert.equal(m.preventActivation(win), false);
  assert.equal(m.preventActivation(win), false);
  assert.equal(logs.length, 1);
});
