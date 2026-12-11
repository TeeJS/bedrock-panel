'use strict';
// Hotkeys the OS refused: the bookkeeping and the user-facing text (app/hotkeyFailures.js), and that
// main.js and the editor are wired to them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const HKF = require('../app/hotkeyFailures');

test('a refused hotkey is listed once per pass and told to the user once while it keeps failing', () => {
  const f = HKF.createHotkeyFailures();
  f.begin(); f.add('Ctrl+`', '-> lucidtype dictation'); f.add('Ctrl+`', '-> again'); f.add('', 'x');
  assert.deepStrictEqual(f.combos(), ['Ctrl+`']);
  assert.deepStrictEqual(f.takeNew().map(x => x.combo), ['Ctrl+`']);
  // The next save re-registers everything; the same failure is not announced again.
  f.begin(); f.add('Ctrl+`', '-> lucidtype dictation');
  assert.deepStrictEqual(f.takeNew(), []);
  assert.deepStrictEqual(f.combos(), ['Ctrl+`'], 'still listed for the tray and the editor');
});

test('a hotkey that worked in between is announced again; a second failure is announced alone', () => {
  const f = HKF.createHotkeyFailures();
  f.begin(); f.add('Ctrl+A', ''); f.takeNew();
  f.begin(); assert.deepStrictEqual(f.takeNew(), []); assert.deepStrictEqual(f.combos(), []);
  f.begin(); f.add('Ctrl+A', ''); assert.deepStrictEqual(f.takeNew().map(x => x.combo), ['Ctrl+A']);
  f.begin(); f.add('Ctrl+A', ''); f.add('Ctrl+B', '');
  assert.deepStrictEqual(f.takeNew().map(x => x.combo), ['Ctrl+B']);
});

test('the notice names the hotkeys, says what happens, and is honest about the cause', () => {
  assert.strictEqual(HKF.noticeFor([]), null);
  const one = HKF.noticeFor([{ combo: 'Ctrl+`' }]);
  assert.strictEqual(one.title, "A hotkey isn't working");
  assert.match(one.body, /^Ctrl\+` couldn't be set up as a hotkey, so pressing it does nothing in Bedrock Panel\. Another program is probably using it\. Click here to pick a different one\.$/);
  const three = HKF.noticeFor([{ combo: 'A' }, { combo: 'B' }, { combo: 'C' }]);
  assert.strictEqual(three.title, "Some hotkeys aren't working");
  assert.match(three.body, /^A, B and C couldn't be set up as hotkeys, so pressing them does nothing/);
  assert.strictEqual(HKF.trayLabel('Ctrl+`'), "Fix hotkey: Ctrl+` isn't working…");
});

test('main.js records every refusal and reports after each registration pass', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  const reg = main.slice(main.indexOf('function registerHotkey('), main.indexOf('function openHotkeyInEditor('));
  assert.match(reg, /if \(!ok\) hotkeyFailures\.add\(combo, label\)/);
  assert.match(reg, /catch \(e\) \{[^}]*hotkeyFailures\.add\(combo, label\)/, 'a register throw counts as a failure too');
  const apply = main.slice(main.indexOf('function applyShortcuts()'), main.indexOf('function registerSlideHotkeys()'));
  assert.ok(apply.indexOf('hotkeyFailures.begin()') < apply.indexOf('shortcuts.unregisterAll()'), 'the list starts empty each pass');
  assert.ok(apply.lastIndexOf('reportHotkeyFailures()') > apply.indexOf('registerSlideHotkeys()'), 'reported after the last registration');
  assert.match(main, /HKF\.trayLabel\(c\), click: \(\) => openHotkeyInEditor\(c\)/, 'the tray line opens the editor on that hotkey');
  assert.match(main, /n\.on\('click', \(\) => openHotkeyInEditor\(fresh\[0\]\.combo\)\)/, 'the notice opens the editor on that hotkey');
});

test('the editor routes hotkey:<combo> to the page that owns it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'config.js'), 'utf8');
  assert.match(src, /if \(target\.indexOf\('hotkey:'\) === 0\) \{ goToHotkey\(target\.slice\(7\)\); return; \}/);
  const m = src.match(/async function goToHotkey\(combo\) \{[\s\S]*?\n  \}\n/);
  assert.ok(m, 'goToHotkey not found');
  const run = cfg => {
    const st = { leftTab: '', view: 'pages', gi: -1, paneIndex: -1, settingsTab: '', renders: 0 };
    const body = m[0].replace('async function goToHotkey(combo) {', '').replace(/\n  \}\n$/, '');
    const fn = new Function('config', 'st', 'configApi', 'document', 'setTimeout', 'markFailedHotkeys', 'combo',
      'let leftTab, view = st.view, gi, ti, selEnd, paneIndex, settingsTab, ledState; const render = () => { st.renders++; };' +
      'return (async () => {' + body + '})().then(() => Object.assign(st, { leftTab, view, gi, paneIndex, settingsTab }));');
    return fn(cfg, st, { getLighting: async () => ({}) }, { querySelectorAll: () => [] }, () => {}, () => {}, cfg.combo);
  };
  const cfg = {
    grids: [{ id: 'a' }, { id: 'lt', kind: 'app', app: 'lucidtype', options: { dictationHotkey: 'Ctrl+`' } }, { id: 'p', shortcut: 'Ctrl+1' }],
    panes: [{ id: 'x' }, { id: 'y', shortcut: 'Ctrl+2' }],
    settings: { meeting: { slideHotkeyManual: 'Ctrl+3' } },
  };
  return Promise.all([
    run(Object.assign({ combo: 'Ctrl+`' }, cfg)).then(s => { assert.strictEqual(s.view, 'pages'); assert.strictEqual(s.gi, 1); assert.strictEqual(s.renders, 1); }),
    run(Object.assign({ combo: 'Ctrl+1' }, cfg)).then(s => { assert.strictEqual(s.gi, 2); }),
    run(Object.assign({ combo: 'Ctrl+2' }, cfg)).then(s => { assert.strictEqual(s.view, 'panes'); assert.strictEqual(s.paneIndex, 1); assert.strictEqual(s.leftTab, 'panes'); }),
    run(Object.assign({ combo: 'Ctrl+3' }, cfg)).then(s => { assert.strictEqual(s.view, 'settings'); assert.strictEqual(s.settingsTab, 'meeting'); }),
    run(Object.assign({ combo: 'Ctrl+9' }, cfg)).then(s => { assert.strictEqual(s.view, 'settings'); assert.strictEqual(s.settingsTab, 'software'); }),
  ]);
});
