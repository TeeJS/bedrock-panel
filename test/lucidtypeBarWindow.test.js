'use strict';
// Bar window host (app/lucidtypeBarWindow.js) with a fake BrowserWindow: the page-load race only.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

function loadWithFakeElectron() {
  const wins = [];
  class FakeWin {
    constructor() {
      this.handlers = {}; this.sent = []; this.visible = false; wins.push(this);
      this.webContents = { on: (ev, fn) => { this.handlers[ev] = fn; }, send: (ch, v) => this.sent.push([ch, v]) };
    }
    on() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadURL() {}
    isDestroyed() { return false; }
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    getSize() { return [300, 44]; } setSize() {} setPosition() {} setBounds() {} getBounds() { return { x: 0, y: 0, width: 300, height: 44 }; }
  }
  const disp = { workArea: { x: 0, y: 0, width: 1920, height: 1040 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const fake = { BrowserWindow: FakeWin, screen: { getPrimaryDisplay: () => disp, getDisplayMatching: () => disp, getCursorScreenPoint: () => ({ x: 0, y: 0 }) } };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? fake : orig.call(this, req, ...rest); };
  const p = require.resolve('../app/lucidtypeBarWindow');
  delete require.cache[p];
  try { return { mod: require(p), wins }; } finally { Module._load = orig; }
}

function make() {
  const { mod, wins } = loadWithFakeElectron();
  const bar = mod.createBarWindow({ preload: 'p', url: 'u', getPos: () => null, savePos: () => {}, onAction: () => {}, noActivate: () => true });
  return { bar, wins, load: () => wins[0].handlers['did-finish-load'](), states: () => wins[0].sent.filter(s => s[0] === 'lucid-bar-state').map(s => s[1]) };
}

test('hide before the page loads: the bar does not reopen when the load finishes', () => {
  const r = make();
  r.bar.show('recording');
  r.bar.setState('working');
  r.bar.hide();
  r.load();
  assert.strictEqual(r.bar.isOpen(), false);
  assert.strictEqual(r.wins[0].visible, false);
  assert.deepStrictEqual(r.states(), []);
});

test('state changes before the page loads: the bar opens on the latest one', () => {
  const r = make();
  r.bar.show('recording');
  r.bar.setState('working');
  r.load();
  assert.strictEqual(r.bar.isOpen(), true);
  assert.deepStrictEqual(r.states(), ['working']);
});
