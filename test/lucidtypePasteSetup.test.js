'use strict';
// app/lucidtypePasteSetup.js: the Mac "Pasting" setup window (what it shows, when it opens, and that it
// takes the user to macOS's page instead of describing where it is).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createPasteSetup, view, appLocation, SCOPE } = require('../app/lucidtypePasteSetup');

const base = { method: '', permission: 'not-granted', canPrompt: false, location: 'the Applications folder' };

test('view: each state shows what is needed and no more', () => {
  const need = view(base);
  assert.equal(need.ok, false);
  assert.equal(need.steps.length, 4);
  assert.deepEqual(need.buttons.map(b => b.id), ['open']);
  assert.match(need.steps[0], /the Applications folder/);
  const old = view({ ...base, canPrompt: true });   // before macOS 27.3
  assert.deepEqual([old.steps.length, old.buttons.map(b => b.id), old.buttons.map(b => !!b.primary)], [1, ['allow', 'open'], [true, false]]);
  const some = view({ ...base, permission: 'chosen-apps' });
  assert.deepEqual([some.ok, some.buttons[0].label], [true, 'Add apps…']);
  const all = view({ ...base, permission: 'granted' });
  assert.deepEqual([all.ok, all.steps, all.buttons], [true, [], []]);
  const broken = view({ ...base, permission: 'unavailable' });
  assert.deepEqual([broken.ok, broken.buttons[0].id], [false, 'download']);
  const failed = view({ ...base, permission: 'error' });
  assert.deepEqual([failed.ok, failed.steps, failed.buttons], [false, [], []], 'no steps for a permission nobody asked macOS about');
  assert.doesNotMatch(failed.status, /allow/i);
  const clip = view({ ...base, method: 'clipboard' });
  assert.deepEqual([clip.ok, clip.status, clip.steps, clip.buttons], [true, '', [], []]);
  assert.equal(view({ ...base, method: 'nonsense' }).method, '');
});

test('view: it never tells the user to go looking (T.J. #1264)', () => {
  for (const permission of ['not-granted', 'chosen-apps', 'granted', 'unavailable', 'error']) for (const canPrompt of [true, false]) {
    const v = view({ ...base, permission, canPrompt });
    if (v.steps.length) assert.ok(v.buttons.length, 'steps always come with the button that opens the page');
    assert.doesNotMatch(JSON.stringify(v), /→|Privacy & Security/);
  }
});

test('appLocation names the folder the way Finder does', () => {
  assert.equal(appLocation('/Applications/Bedrock Panel.app', '/Users/x'), 'the Applications folder');
  assert.equal(appLocation('/Users/x/Applications/Bedrock Panel.app', '/Users/x'), 'the Applications folder inside your home folder');
  assert.equal(appLocation('/Users/x/Portable Apps/bedrock-panel/Bedrock Panel.app', '/Users/x'), 'the “bedrock-panel” folder');
});

// An open window polls; a failed test must not leave one behind and hang the run.
const opened = [];
test.afterEach(() => { for (const close of opened.splice(0)) close(); });

function rig(o = {}) {
  const c = { pages: 0, asked: 0, windows: [], method: o.method || '', sent: [] };
  class Win extends EventEmitter {
    constructor(opts) { super(); this.opts = opts; this.webContents = new EventEmitter(); this.webContents.send = (ch, s) => c.sent.push(s); this.webContents.setWindowOpenHandler = () => {}; c.windows.push(this); }
    isDestroyed() { return !!this.dead; }
    show() { this.shown = (this.shown || 0) + 1; }
    close() { this.dead = true; this.emit('closed'); }
    setMenuBarVisibility() {} loadFile() {}
  }
  const s = createPasteSetup({ BrowserWindow: Win,
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 800 } }) },
    macPaste: { permission: () => o.permission || 'not-granted', canPrompt: () => !!o.canPrompt, request: () => { c.asked++; } },
    getMethod: () => c.method, setMethod: v => { if (o.saveFails) return false; c.method = v; return true; }, openPage: () => { c.pages++; }, openDownload: () => { c.downloads = (c.downloads || 0) + 1; }, busy: () => !!o.busy, location: () => 'x' });
  c.say = (ch, d) => c.windows[0].webContents.emit('ipc-message', {}, ch, d);
  c.close = () => c.windows.forEach(w => { if (!w.dead) w.close(); });
  opened.push(c.close);
  return { s, c };
}

test('the bar\'s button: the window opens AND macOS\'s page opens beside it; the window floats', () => {
  const { s, c } = rig();
  s.open('page');
  assert.equal(c.pages, 1);
  assert.equal(c.windows[0].opts.alwaysOnTop, true);
  s.open('page');
  assert.equal(c.windows.length, 1, 'one window, shown again');
  assert.deepEqual([s.isWindow(c.windows[0]), s.isWindow({}), s.isWindow(null)], [true, false, false]);
  assert.equal(c.pages, 2);
  c.close();
});

test('the page is not opened when there is nothing to do there', () => {
  for (const o of [{ permission: 'granted' }, { permission: 'unavailable' }, { permission: 'error' }, { method: 'clipboard' }]) {
    const { s, c } = rig(o);
    s.open('page');
    assert.equal(c.pages, 0);
    c.close();
  }
});

test('before macOS 27.3 each button brings up one of macOS\'s screens, and none while dictating', () => {
  const o = { canPrompt: true };
  const { s, c } = rig(o);
  s.open(false);
  assert.deepEqual([c.asked, c.pages], [0, 0]);
  c.say('paste-setup-button', 'allow');
  assert.deepEqual([c.asked, c.pages], [1, 0], 'Allow pasting: the box');
  c.say('paste-setup-button', 'open');
  assert.deepEqual([c.asked, c.pages], [1, 1], 'Open System Settings: the page');
  o.busy = true;
  c.say('paste-setup-button', 'allow');
  c.say('paste-setup-button', 'open');
  assert.deepEqual([c.asked, c.pages], [1, 1]);
  c.close();
});

test('a blocked paste or the bar\'s button opens the window with just one of macOS\'s two screens', () => {
  for (const canPrompt of [true, false]) {
    const { s, c } = rig({ canPrompt });
    s.open('ask');
    assert.deepEqual([c.asked, c.pages, c.windows.length], [1, 0, 1]);
    s.open('page');
    assert.deepEqual([c.asked, c.pages, c.windows.length], [1, 1, 1]);
    c.close();
  }
  for (const how of ['ask', 'page']) {
    const { s, c } = rig({ canPrompt: true, method: 'clipboard' });
    s.open(how);
    assert.deepEqual([c.asked, c.pages], [0, 0]);
    c.close();
  }
});

test('switching on hands-free opens it only when something is missing', () => {
  for (const [o, want] of [[{}, true], [{ permission: 'unavailable' }, true], [{ permission: 'error' }, false], [{ permission: 'granted' }, false], [{ permission: 'chosen-apps' }, false], [{ method: 'clipboard' }, false]]) {
    const { s, c } = rig(o);
    assert.equal(s.openIfNeeded(), want);
    assert.equal(c.windows.length, want ? 1 : 0);
    assert.equal(c.pages, 0);
    c.close();
  }
});

test('the window\'s clicks: the choice is saved, the button opens the page, Done closes', () => {
  const { s, c } = rig();
  s.open(false);
  c.say('paste-setup-ready');
  assert.equal(c.sent.length, 1);
  c.say('paste-setup-method', 'clipboard');
  assert.equal(c.method, 'clipboard');
  c.say('paste-setup-method', 'anything else');
  assert.equal(c.method, '');
  c.say('paste-setup-button', 'open');
  assert.equal(c.pages, 1);
  c.say('paste-setup-close');
  assert.equal(c.windows[0].dead, true);
});

test('while something is being dictated the window\'s buttons lead nowhere', () => {
  const o = { busy: true };
  const { s, c } = rig(o);
  s.open(false);
  c.say('paste-setup-button', 'open');
  assert.equal(c.pages, 0);
  assert.equal(c.sent[c.sent.length - 1].busy, true, 'and the page is told why');
  o.busy = false;
  c.say('paste-setup-button', 'open');
  assert.equal(c.pages, 1);
  c.say('paste-setup-button', 'download');
  assert.deepEqual([c.pages, c.downloads], [1, 1]);
  c.close();
});

test('a choice that could not be saved: the old one stays, and the window says so until one is saved', () => {
  const o = { saveFails: true };
  const { s, c } = rig(o);
  const last = () => c.sent[c.sent.length - 1];
  s.open(false);
  c.say('paste-setup-method', 'clipboard');
  assert.equal(last().method, '');
  assert.match(last().error, /Couldn’t save/);
  o.saveFails = false;
  c.say('paste-setup-method', 'clipboard');
  assert.deepEqual([last().method, last().error], ['clipboard', '']);
  c.close();
});

test('the window and the editor\'s Pasting line say the same thing about what the choice covers', () => {
  const editor = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'config.js'), 'utf8');
  assert.equal(view(base).scope, SCOPE);
  assert.ok(editor.includes('>' + SCOPE + '<'));
});
