'use strict';
// The editor (app/config.js) is a renderer script, so this test runs its real code from the source
// text: the queue helper plus the start-up block, from the settingsNav listener through
// settingsNav.ready(). Regression for PR #132 review: on a cold editor start, main sends "open
// Settings on tab X" at did-finish-load, before the editor's async start-up has its config; that
// request must still land on the Settings view and tab.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'config.js'), 'utf8');
const helper = src.match(/function makeSettingsTabQueue\(go\) \{[\s\S]*?\n\}/);
const start = src.indexOf('  const settingsNav = makeSettingsTabQueue(');
const readyAt = src.indexOf('settingsNav.ready();');
assert.ok(helper && start > 0 && readyAt > start, 'editor start-up block not found in app/config.js');
const block = src.slice(start, src.indexOf('\n', readyAt));

// Starts the real start-up block with getConfig held open. Returns controls and the editor state.
function bootEditor() {
  let releaseConfig, listener = null, renders = 0;
  const configApi = {
    getConfig: () => new Promise(res => { releaseConfig = () => res({ grids: [] }); }),
    onOpenSettingsTab: cb => { listener = cb; },
    getLighting: async () => ({}), getAppVersion: async () => '1.0.0', getUpdateStatus: async () => ({}),
    onUpdateStatus() {}, openUpdatePrompt() {}, getApps: async () => [], getHaCache: async () => ({}),
  };
  const ctx = {
    configApi, renders: () => renders,
    document: { querySelector: () => null, getElementById: () => null },
    render() { renders++; }, setState() {}, snapConfig: c => c, softwarePaneMode: () => false, renderUpdateUi() {},
  };
  vm.createContext(ctx);
  vm.runInContext([
    "let config, baseConfig, leftTab = 'pages', view = 'pages', settingsTab = 'software', paneIndex = 0,",
    '  ledState = null, updateStatus = null, appDefs = [], haCacheLocal = null, done;',
    helper[0],
    'const startupDone = new Promise(r => { done = r; });',
    block.replace('settingsNav.ready();', 'settingsNav.ready(); done();'),
    '  })();',
    'this.state = () => ({ view, settingsTab }); this.startupDone = startupDone;',
  ].join('\n'), ctx);
  return { ctx, send: tab => listener(tab), releaseConfig: () => releaseConfig() };
}
const settle = () => new Promise(r => setImmediate(r));

test('cold start: a request sent while getConfig is still pending lands on Settings → that tab', async () => {
  const ed = bootEditor();
  ed.send('ttsstt');                 // main's did-finish-load send, before the editor has its config
  await settle();
  assert.deepStrictEqual({ ...ed.ctx.state() }, { view: 'pages', settingsTab: 'software' });   // not applied yet
  ed.releaseConfig();
  await ed.ctx.startupDone; await settle();
  assert.deepStrictEqual({ ...ed.ctx.state() }, { view: 'settings', settingsTab: 'ttsstt' });
});

test('warm editor: a request after start-up applies at once', async () => {
  const ed = bootEditor();
  ed.releaseConfig();
  await ed.ctx.startupDone; await settle();
  assert.deepStrictEqual({ ...ed.ctx.state() }, { view: 'pages', settingsTab: 'software' });
  ed.send('ttsstt'); await settle();
  assert.deepStrictEqual({ ...ed.ctx.state() }, { view: 'settings', settingsTab: 'ttsstt' });
});

test('only the latest early request is kept', async () => {
  const ed = bootEditor();
  ed.send('audio'); ed.send('ttsstt');
  ed.releaseConfig();
  await ed.ctx.startupDone; await settle();
  assert.strictEqual(ed.ctx.state().settingsTab, 'ttsstt');
});

test('a section target (Linux typing) opens its tab and scrolls that section into view', async () => {
  const ed = bootEditor();
  ed.releaseConfig();
  await ed.ctx.startupDone; await settle();
  const scrolled = [];
  ed.ctx.document = { querySelector: () => ({ scrollTop: 50 }), getElementById: id => ({ scrollIntoView: () => scrolled.push(id) }) };
  ed.send('hardware-typing'); await settle();
  assert.deepStrictEqual({ ...ed.ctx.state() }, { view: 'settings', settingsTab: 'hardware' });
  assert.deepStrictEqual(scrolled, ['secLinuxTyping']);
});
