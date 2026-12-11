'use strict';
/*
 * lucidtypePasteSetup.js: the Mac's "Pasting" setup window, the same step LucidType's setup has: choose
 * "Paste for me" or "Clipboard only", and for the first one, the exact steps with a live status.
 *
 * It opens by itself when a paste was blocked or hands-free is switched on without the permission, and
 * from the recording bar's and the editor's buttons. Opening it for a blocked paste also opens macOS's
 * own page (or, before 27.3, first its permission box) beside it, so nobody ever has to look for a
 * setting (T.J. #1264).
 *
 * view(...) is pure (what the window shows); createPasteSetup(...) is the window.
 */
const path = require('path');

const PASTE_FOR_ME = '', CLIPBOARD_ONLY = 'clipboard';
const SCOPE = 'Applies to all your hands-free dictation. Saved right away.';   // the editor's Pasting line says the same
const validMethod = v => (v === CLIPBOARD_ONLY ? CLIPBOARD_ONLY : PASTE_FOR_ME);

// Where the app is, the way Finder names it, for macOS's "+" file picker.
function appLocation(appPath, home) {
  const dir = path.posix.dirname(String(appPath || ''));
  if (dir === '/Applications') return 'the Applications folder';
  if (home && dir === home + '/Applications') return 'the Applications folder inside your home folder';
  return 'the “' + path.posix.basename(dir) + '” folder';
}

// permission: 'granted' | 'chosen-apps' | 'not-granted' | 'unavailable' | 'error'. canPrompt: before macOS 27.3.
// busy: a recording or its paste is still running, so nothing here may open another window.
function view({ method, permission, canPrompt, location, busy, saveFailed }) {
  const clipboard = validMethod(method) === CLIPBOARD_ONLY;
  const v = {
    method: validMethod(method),
    choices: [
      { value: PASTE_FOR_ME, label: 'Paste for me', note: 'Bedrock Panel presses ⌘V for you. macOS has to allow that once.' },
      { value: CLIPBOARD_ONLY, label: 'Clipboard only (press ⌘V yourself)', note: 'No permission needed. Your text goes on the clipboard, and you press ⌘V.' },
    ],
    steps: [], status: '', ok: false, buttons: [], busy: !!busy,
    scope: SCOPE, error: saveFailed ? 'Couldn’t save that choice, so nothing changed. Try again.' : '',
  };
  if (clipboard) { v.ok = true; return v; }
  if (permission === 'granted') { v.ok = true; v.status = '✓ Allowed. Bedrock Panel can paste into any app.'; return v; }
  if (permission === 'chosen-apps') {
    v.ok = true;
    v.status = '✓ Allowed for the apps you chose.';
    v.steps = ['To add another app: click ⓘ next to Bedrock Panel, then +, pick the app, and set it to “At Any Time”.'];
    v.buttons = [{ id: 'open', label: 'Add apps…', primary: true }];
    return v;
  }
  if (permission === 'unavailable') {
    v.status = 'This copy of Bedrock Panel can’t paste: part of it is missing.';
    v.steps = ['Download Bedrock Panel and install it again, or choose “Clipboard only” above.'];
    v.buttons = [{ id: 'download', label: 'Download Bedrock Panel…', primary: true }];
    return v;
  }
  if (permission === 'error') {
    v.status = 'Bedrock Panel couldn’t check whether it may paste. “Clipboard only” works without that.';
    return v;
  }
  v.status = 'Not allowed yet. This updates on its own once you allow it.';
  if (canPrompt) {
    v.steps = ['Click “Allow pasting”, then switch Bedrock Panel on in the page that opens.'];
    v.buttons = [{ id: 'allow', label: 'Allow pasting', primary: true }];
    return v;
  }
  v.steps = [
    'Click + below the list, then Bedrock Panel (under “Recently Requested”). Not there? Click “Choose App…” and pick Bedrock Panel in ' + location + '.',
    'Click “Choose Apps”. (Not “Override System Protections”: that is control of everything.)',
    'Add the apps you write in: TextEdit, Mail, Outlook, Teams, your browser…',
    'Next to each app, change “Ask First” to “At Any Time”, then click Done.',
  ];
  v.buttons = [{ id: 'open', label: 'Open System Settings', primary: true }];
  return v;
}

const POLL_MS = 1000;   // the live status, only while the window is open

function createPasteSetup({ BrowserWindow, screen, macPaste, getMethod, setMethod, openPage, openDownload, busy, location, dark, log }) {
  const say = log || (() => {});
  let win = null, timer = null, saveFailed = false;
  const state = () => Object.assign(view({ method: getMethod(), permission: macPaste.permission(), canPrompt: macPaste.canPrompt(), location: location(), busy: !!(busy && busy()), saveFailed }), { dark: !!(dark && dark()) });
  function push() { if (win && !win.isDestroyed()) { try { win.webContents.send('paste-setup-state', state()); } catch (e) {} } }
  // macOS's page. Before 27.3 Apple's own permission box comes first; it also lists the app there.
  function goToPage() {
    if (macPaste.canPrompt()) macPaste.request();
    say('pasting setup: opening the macOS page (' + macPaste.permission() + ')');
    openPage();
  }
  function onMessage(channel, data) {
    if (channel === 'paste-setup-ready') return push();
    if (channel === 'paste-setup-method') { saveFailed = !setMethod(validMethod(data)); return push(); }
    if (channel === 'paste-setup-button') {
      if (busy && busy()) return push();   // another window in front now would catch the paste
      return data === 'download' ? openDownload() : goToPage();   // the rest all lead to the one macOS page
    }
    if (channel === 'paste-setup-close') { if (win && !win.isDestroyed()) win.close(); }
  }
  // takeThere: also open macOS's page (true: the bar's button), or just one of its two screens (a blocked
  // paste: 'ask' = the permission box, 'page' = the page). The window floats, so its steps stay readable
  // beside System Settings.
  function open(takeThere) {
    saveFailed = false;
    if (win && !win.isDestroyed()) { win.show(); push(); }
    else {
      const width = 460, height = 620;
      const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      win = new BrowserWindow({
        width, height, x: wa.x + wa.width - width - 24, y: wa.y + 24, title: 'Pasting',
        useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        alwaysOnTop: true, show: true, backgroundColor: dark && dark() ? '#11151c' : '#f4f6f8',
        webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(__dirname, 'lucidtype-paste-preload.js') },
      });
      win.setMenuBarVisibility(false);
      win.webContents.on('ipc-message', (_e, channel, data) => onMessage(channel, data));
      win.webContents.on('will-navigate', e => e.preventDefault());
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.on('closed', () => { clearInterval(timer); timer = null; win = null; });
      win.loadFile(path.join(__dirname, 'lucidtype-paste.html'));
      timer = setInterval(push, POLL_MS);
    }
    if (takeThere && ['not-granted', 'chosen-apps'].includes(macPaste.permission()) && getMethod() !== CLIPBOARD_ONLY) {
      if (takeThere === 'ask') { say('pasting setup: asking macOS (' + macPaste.permission() + ')'); macPaste.request(); }
      else if (takeThere === 'page') { say('pasting setup: opening the macOS page (' + macPaste.permission() + ')'); openPage(); }
      else goToPage();
    }
  }
  // Hands-free was just switched on: only speak up when something is actually missing.
  function openIfNeeded() {
    if (getMethod() === CLIPBOARD_ONLY || !['not-granted', 'unavailable'].includes(macPaste.permission())) return false;
    open(false);
    return true;
  }
  return { open, openIfNeeded, isWindow: w => !!w && w === win };
}

module.exports = { createPasteSetup, view, appLocation, validMethod, PASTE_FOR_ME, CLIPBOARD_ONLY, SCOPE };
