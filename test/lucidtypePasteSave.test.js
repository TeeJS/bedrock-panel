'use strict';
// The Pasting choice ("Paste for me" / "Clipboard only") against main.js's REAL editor Save: the choice
// is saved right away, so an editor that was already open holds an older copy when it saves.
const test = require('node:test');
const assert = require('node:assert/strict');
const { editorSave } = require('./helpers/editorSave');

const opened = [];
test.afterEach(() => { for (const r of opened.splice(0)) r.remove(); });
function rig(settings = {}) {
  const r = editorSave({ config: { activeGridId: 'p', grids: [{ id: 'p', name: 'LucidType', kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }], settings } });
  opened.push(r);
  return r;
}
const choice = r => r.disk().settings.handsfreePaste;
const pause = r => r.disk().grids[0].options.silenceMs;

test('an editor opened before the choice saves its own edit and leaves the choice alone', () => {
  for (const [before, after] of [[undefined, 'clipboard'], ['clipboard', ''], ['', 'clipboard']]) {
    const r = rig(before === undefined ? {} : { handsfreePaste: before });
    const editor = r.invoke('getConfig');
    assert.equal(r.ctx.setLucidPasteMethod(after), true);
    assert.equal(choice(r), after, 'on disk before anyone presses Save');
    editor.grids[0].options.silenceMs = 900;
    assert.equal(editor.settings.handsfreePaste, before, 'the editor really is stale');
    assert.deepEqual(r.invoke('saveConfigFromEditor', editor), { ok: true });
    assert.deepEqual([choice(r), pause(r), r.ctx.lucidPasteMethod()], [after, 900, after]);
    // ...and that editor, still holding the old copy, saves again.
    editor.grids[0].options.silenceMs = 800;
    r.invoke('saveConfigFromEditor', editor);
    assert.deepEqual([choice(r), pause(r)], [after, 800]);
  }
});

test('never chosen: an editor Save does not write one', () => {
  const r = rig();
  const editor = r.invoke('getConfig');
  editor.settings.handsfreePaste = 'clipboard';   // nothing in the editor can do this
  r.invoke('saveConfigFromEditor', editor);
  assert.equal('handsfreePaste' in r.disk().settings, false);
});

test('a choice with the page removed, or never there, still survives an editor Save', () => {
  const r = rig();
  const editor = r.invoke('getConfig');
  r.ctx.setLucidPasteMethod('clipboard');
  editor.grids = [{ id: 'q', name: 'Other', cols: 8, rows: 2, tiles: [] }];
  assert.deepEqual(r.invoke('saveConfigFromEditor', editor), { ok: true });
  assert.deepEqual([choice(r), r.disk().grids.map(g => g.id)], ['clipboard', ['q']]);
});

for (const fail of ['write', 'rename']) {
  test('the editor\'s Save fails (' + fail + '): reported, the file and the choice are untouched, and a retry saves both', () => {
    const r = rig();
    const editor = r.invoke('getConfig');
    r.ctx.setLucidPasteMethod('clipboard');
    const file = r.raw(), live = r.ctx.config;
    editor.grids[0].options.silenceMs = 900;
    r.effects.length = 0; r.sent.length = 0;
    r.fail = fail;
    assert.deepEqual(r.invoke('saveConfigFromEditor', editor), { ok: false, error: 'secure persistence failed' });
    assert.equal(r.raw(), file);
    assert.deepEqual(r.files(), ['config.json'], 'no half-written file left');
    assert.equal(r.ctx.config, live, 'the app runs on what it had');
    assert.equal(r.ctx.lucidPasteMethod(), 'clipboard');
    assert.deepEqual([r.effects, r.sent], [[], []], 'nothing acts on settings that were not saved');
    r.fail = '';
    assert.deepEqual(r.invoke('saveConfigFromEditor', editor), { ok: true });
    assert.deepEqual([choice(r), pause(r)], ['clipboard', 900]);
  });

  test('the choice itself fails to save (' + fail + '): the old one stays, also through a later editor Save', () => {
    const r = rig({ handsfreePaste: 'clipboard' });
    const editor = r.invoke('getConfig'), file = r.raw();
    r.fail = fail;
    assert.equal(r.ctx.setLucidPasteMethod(''), false);
    assert.deepEqual([r.ctx.lucidPasteMethod(), r.raw(), r.files(), r.sent], ['clipboard', file, ['config.json'], []]);
    r.fail = '';
    r.invoke('saveConfigFromEditor', editor);
    assert.equal(choice(r), 'clipboard');
  });
}

test('a saved choice tells the open editor to reload; the editor\'s own Save does not', () => {
  const r = rig();
  r.ctx.setLucidPasteMethod('clipboard');
  assert.deepEqual(r.sent, ['configChangedExternally']);
  r.invoke('saveConfigFromEditor', r.invoke('getConfig'));
  assert.deepEqual(r.sent, ['configChangedExternally']);
});

test('a Save from any window but the editor is refused', () => {
  const r = rig({ handsfreePaste: 'clipboard' });
  const file = r.raw();
  const answer = r.handlers.saveConfigFromEditor({ sender: {} }, { grids: [], settings: { handsfreePaste: '' } });
  assert.deepEqual([answer.ok, r.raw()], [false, file]);
});
