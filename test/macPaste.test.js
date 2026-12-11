'use strict';
// app/macPaste.js: when the Mac presses Cmd+V, when it says why not, and when it opens the setup. The
// rules are LucidType's; the native add-on is a fake here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMacPaste, OPEN_EVERY_MS } = require('../app/macPaste');

function rig(o = {}) {
  const c = { wrote: [], keys: 0, opened: 0, self: 0, timers: [], now: 0 };
  const st = { perm: 'granted', front: '42\ncom.apple.mail\nMail', listed: [], clipboardOnly: false, self: true, keyOk: true, ...o };
  const m = createMacPaste({
    platform: st.platform || 'darwin', log: () => {}, selfPid: 7, now: () => c.now,
    load: st.load || (() => ({ permission: () => st.perm, canPrompt: () => false, canControl: b => st.listed.includes(b), frontmost: () => st.front, request() {}, pasteCmdV: () => { c.keys++; return st.keyOk; } })),
    setTimeout: f => (st.hold ? c.timers.push(f) : f()),
    clipboardWrite: t => { if (st.clipFail) return Promise.reject(new Error('no')); c.wrote.push(t); return Promise.resolve(); },
    clipboardOnly: () => st.clipboardOnly,
    pasteIntoSelf: () => { c.self++; return st.self; },
    openSetup: () => { c.opened++; },
  });
  return { m, c, st };
}

test('allowed: the text goes on the clipboard, then one Cmd+V', async () => {
  const { m, c } = rig();
  assert.deepEqual(await m.paste('hi'), { ok: true });
  assert.deepEqual(c.wrote, ['hi']);
  assert.equal(c.keys, 1);
  assert.equal(c.opened, 0);
});

test('not allowed: no key is pressed, the text stays on the clipboard, and the setup opens', async () => {
  const { m, c, st } = rig({ perm: 'not-granted' });
  assert.deepEqual(await m.paste('hi'), { ok: false, reason: 'accessibility' });
  assert.deepEqual(c.wrote, ['hi']);
  assert.equal(c.keys, 0);
  assert.equal(c.opened, 1);
  st.perm = 'granted';   // the permission arriving never retries the old paste
  await new Promise(r => setImmediate(r));
  assert.equal(c.keys, 0);
});

test('the setup opens by itself at most once a minute', async () => {
  const { m, c } = rig({ perm: 'not-granted' });
  await m.paste('a');
  c.now = OPEN_EVERY_MS - 1;
  await m.paste('b');
  assert.equal(c.opened, 1);
  c.now = OPEN_EVERY_MS;
  await m.paste('c');
  assert.equal(c.opened, 2);
});

test('the add-on fails to answer: our fault, never reported as macOS saying no', async () => {
  const load = () => ({ permission: () => { throw new Error('boom'); }, frontmost: () => '42\ncom.apple.mail\nMail', pasteCmdV: () => { throw new Error('must not be reached'); } });
  const { m, c } = rig({ load });
  assert.equal(m.permission(), 'error');
  assert.deepEqual(await m.paste('x'), { ok: false, reason: 'check-failed' });
  assert.deepEqual([c.wrote, c.opened], [['x'], 0]);
  assert.deepEqual(await rig({ load, clipboardOnly: true }).m.paste('x'), { ok: true, clipboardOnly: true });
});

test('chosen apps: a listed app pastes; another one is tried, named, and does not open anything', async () => {
  const listed = rig({ perm: 'chosen-apps', listed: ['com.apple.mail'] });
  assert.deepEqual(await listed.m.paste('x'), { ok: true });
  const other = rig({ perm: 'chosen-apps', listed: ['com.apple.TextEdit'] });
  assert.deepEqual(await other.m.paste('x'), { ok: false, reason: 'not-listed', app: 'Mail' });
  assert.equal(other.c.keys, 1);
  assert.equal(other.c.opened, 0);
});

test('clipboard only: no key, no permission check, no setup', async () => {
  const { m, c } = rig({ clipboardOnly: true, perm: 'not-granted' });
  assert.deepEqual(await m.paste('x'), { ok: true, clipboardOnly: true });
  assert.deepEqual(c.wrote, ['x']);
  assert.equal(c.keys + c.opened, 0);
});

test('our own window in front: pasted inside the app, whatever the permission', async () => {
  const { m, c, st } = rig({ front: '7\ncom.teejs.bedrockpanel\nBedrock Panel', perm: 'not-granted' });
  assert.deepEqual(await m.paste('x'), { ok: true });
  assert.equal(c.self, 1);
  assert.equal(c.keys + c.opened, 0);
  st.self = false;
  assert.deepEqual(await m.paste('x'), { ok: false, reason: 'error' });
});

test('X in the gap before the key: cancelled, nothing pressed or opened', async () => {
  for (const perm of ['granted', 'not-granted']) {
    const { m, c } = rig({ hold: true, perm });
    let live = true;
    const p = m.paste('x', () => live);
    await new Promise(r => setImmediate(r));
    live = false;
    c.timers.forEach(f => f());
    assert.deepEqual(await p, { ok: false, reason: 'cancelled' });
    assert.equal(c.keys + c.opened, 0);
  }
});

test('a clipboard or keystroke failure is reported, never thrown', async () => {
  assert.deepEqual(await rig({ clipFail: true }).m.paste('x'), { ok: false, reason: 'error' });
  assert.deepEqual(await rig({ keyOk: false }).m.paste('x'), { ok: false, reason: 'error' });
});

test('off the Mac, or without the add-on: unsupported, and nothing throws', () => {
  let loads = 0;
  assert.equal(rig({ platform: 'win32', load: () => { loads++; return {}; } }).m.supported(), false);
  assert.equal(loads, 0);
  const missing = rig({ load: () => { throw new Error('not built'); } }).m;
  assert.equal(missing.supported(), false);
  assert.equal(missing.permission(), 'unavailable');
  assert.deepEqual(missing.frontmost(), { pid: 0, bundleId: '', name: '' });
});

test('without the add-on it fails closed, and "Clipboard only" still works', async () => {
  const load = () => { throw new Error('not built'); };
  const broken = rig({ load });
  assert.deepEqual(await broken.m.paste('x'), { ok: false, reason: 'no-addon' });
  assert.deepEqual(broken.c.wrote, ['x'], 'the text is on the clipboard either way');
  const clip = rig({ load, clipboardOnly: true });
  assert.deepEqual(await clip.m.paste('x'), { ok: true, clipboardOnly: true });
  assert.equal(broken.c.keys + broken.c.self + broken.c.opened + clip.c.keys, 0);
});
