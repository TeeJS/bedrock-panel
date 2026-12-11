'use strict';
// The LucidType tray items (app/lucidtypeTray.js): the Dictation mode submenu (#2) and Reset recording bar
// position, shown only in the hands-free modes (#18). Pure, so no Electron is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { lucidTrayItems } = require('../app/lucidtypeTray');
const { MODES, TEXT } = require('../app/lucidtypeModes');

test('no LucidType page: no tray items at all', () => {
  assert.deepEqual(lucidTrayItems({ hasPage: false, mode: 'raw' }), []);
  assert.deepEqual(lucidTrayItems(), []);
});

test('the submenu lists every mode, in order, with the shared labels', () => {
  const [menu] = lucidTrayItems({ hasPage: true, mode: 'page' });
  assert.equal(menu.label, TEXT.modeMenu);
  assert.deepEqual(menu.submenu.map(i => i.label), MODES.map(m => m.label));
  assert.ok(menu.submenu.every(i => i.type === 'radio'));
});

test('exactly the live mode is ticked', () => {
  for (const m of MODES) {
    const [menu] = lucidTrayItems({ hasPage: true, mode: m.value });
    assert.deepEqual(menu.submenu.filter(i => i.checked).map(i => i.label), [m.label]);
  }
});

test('picking a mode calls setMode with its value', () => {
  const picked = [];
  const [menu] = lucidTrayItems({ hasPage: true, mode: 'page', setMode: v => picked.push(v) });
  menu.submenu.forEach(i => i.click());
  assert.deepEqual(picked, MODES.map(m => m.value));
});

test('Reset recording bar position shows only in the hands-free modes', () => {
  const labels = mode => lucidTrayItems({ hasPage: true, mode }).map(i => i.label);
  assert.deepEqual(labels('page'), [TEXT.modeMenu]);
  assert.deepEqual(labels('raw'), [TEXT.modeMenu, TEXT.resetBar]);
  assert.deepEqual(labels('polished'), [TEXT.modeMenu, TEXT.resetBar]);
});

test('Reset calls resetBar', () => {
  let resets = 0;
  const items = lucidTrayItems({ hasPage: true, mode: 'raw', resetBar: () => { resets++; } });
  items[1].click();
  assert.equal(resets, 1);
});

test('missing callbacks are harmless', () => {
  const items = lucidTrayItems({ hasPage: true, mode: 'polished' });
  assert.doesNotThrow(() => { items[0].submenu[0].click(); items[1].click(); });
});
