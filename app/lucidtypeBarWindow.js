'use strict';
// lucidtypeBarWindow.js — host for the hands-free recording bar window (contract
// docs/handsfree-dictation-contract.md). The bar never takes keyboard focus:
// focusable:false and it is only ever shown with showInactive(). On macOS a click
// on such a window would still ACTIVATE the app (Electron has no setting for it —
// measured in room #873), so the no-activate addon (app/macNoActivate.js) is called
// once before the first show; it is a no-op off darwin.
//
// The host owns placement, the remembered spot and the drag. The drag polls the OS
// cursor every 16 ms (the same shape as LucidType's pillFollowMouse): drag events
// don't reach a can't-be-key window, and the window moves under the pointer, so
// in-window deltas would jitter. Button and menu actions go to onAction; the
// session state machine is in lucidtypeHandsfree.js.
const { BrowserWindow, screen } = require('electron');
const { BAR, validBarPos } = require('./lucidtypeModes');

const DRAG_POLL_MS = 16;    // ~60 fps; a hand moves the mouse slower than this
const FIRST_HEIGHT = 44;    // until the renderer's first 'size' action sizes it

function clampInt(v, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(v))); }

// The bar's top-left for a saved fraction (or the default bottom-centre spot),
// clamped inside the display's work area. barPos (lucidtypeModes.js) refers to the
// bar's BOTTOM edge, so the bar grows upward from it.
function barOrigin(workArea, width, height, pos) {
  const w = Math.min(width, workArea.width), h = Math.min(height, workArea.height);
  let left, bottom;
  if (pos) {
    left = pos.x * (workArea.width - w);
    bottom = workArea.height - pos.y * workArea.height;
  } else {
    left = (workArea.width - w) / 2;
    bottom = workArea.height - BAR.GAP;
  }
  left = clampInt(left, 0, workArea.width - w);
  bottom = clampInt(bottom, h, workArea.height);
  return { x: workArea.x + left, y: workArea.y + bottom - h };
}

// The bar's current position as the saved fraction for the display it sits in
// (lucidtypeModes.js barPos convention), clamped to 0..1.
function barFractions(display, rect) {
  const wa = display.workArea;
  const freeW = wa.width - rect.width, freeH = wa.height;
  if (freeW <= 0 || freeH <= 0) return null;
  const x = (rect.x - wa.x) / freeW;
  const y = (wa.y + wa.height - (rect.y + rect.height)) / freeH;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

function createBarWindow({ preload, url, activeDisplay, getPos, savePos, onAction, noActivate, log }) {
  const say = log || (() => {});
  let win = null;
  let open = false;
  let loaded = false;
  let waitShow = null;        // a show() that arrived before the page finished loading
  let noActivated = false;    // the darwin no-activate call is made once
  let dragTimer = null;
  let grab = null;            // cursor offset from the window's top-left, while dragging

  function display() {
    try { return (activeDisplay && activeDisplay()) || screen.getPrimaryDisplay(); }
    catch (e) { return screen.getPrimaryDisplay(); }
  }

  function ensureWin() {
    if (win && !win.isDestroyed()) return win;
    const opts = {
      show: false,
      width: BAR.MIN_WIDTH, height: FIRST_HEIGHT,
      frame: false, transparent: true, resizable: false, focusable: false,
      skipTaskbar: true, hasShadow: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, preload },
    };
    if (process.platform === 'darwin') {
      // type:'panel' + acceptFirstMouse + the no-activate call below: without all
      // three, a click on the bar brings the app to the front (room #873/#937).
      opts.type = 'panel';
      opts.acceptFirstMouse = true;
    }
    win = new BrowserWindow(opts);
    win.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') {
      try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (e) {}
    }
    win.webContents.on('did-finish-load', () => {
      loaded = true;
      // The bar is a sandboxed page, so the shared names, texts and sizes (the one
      // source: app/lucidtypeModes.js) cross over once, here. A JSON copy: IPC can't
      // carry the aiFailed function in TEXT, and the bar never needs it (main does).
      try {
        const m = require('./lucidtypeModes');
        win.webContents.send('lucid-bar-modes', JSON.parse(JSON.stringify({ TEXT: m.TEXT, STYLES: m.STYLES, BAR: m.BAR })));
      } catch (e) { say('mode copy failed: ' + e.message); }
      if (waitShow) { const st = waitShow; waitShow = null; finishShow(st); }
    });
    win.webContents.on('did-fail-load', (_e, code, desc) => say('page load failed: ' + code + ' ' + desc));
    win.webContents.on('ipc-message', (_e, channel, data) => {
      if (channel === 'lucid-bar-action') routeAction(data);
    });
    win.on('closed', () => {
      stopDrag(false);
      win = null; open = false; loaded = false; waitShow = null;
      noActivated = false;    // a recreated window needs the darwin no-activate call again
    });
    win.loadURL(url);
    return win;
  }

  function finishShow(state) {
    if (!win || win.isDestroyed()) return;
    try {
      const pos = getPos ? validBarPos(getPos()) : null;
      const [bw, bh] = win.getSize();
      const o = barOrigin(display().workArea, bw, bh, pos);
      win.setPosition(o.x, o.y);
      if (process.platform === 'darwin' && !noActivated && noActivate) {
        noActivated = true;
        if (!noActivate(win)) say('no-activate unavailable: clicks may take focus');
      }
      win.showInactive();     // show() would activate the app; the bar must not
      win.setAlwaysOnTop(true, 'screen-saver');
      open = true;
      win.webContents.send('lucid-bar-state', state);
    } catch (e) { say('show failed: ' + e.message); }
  }

  function show(state) {
    const w = ensureWin();
    if (loaded) finishShow(state);
    else waitShow = state;    // delivered from did-finish-load
  }

  function setState(state) {
    if (!loaded && waitShow) { waitShow = state; return; }   // still loading: show the latest state, not the first
    if (win && !win.isDestroyed() && open && loaded) {
      try { win.webContents.send('lucid-bar-state', state); } catch (e) {}
    }
  }

  function setLevel(v) {
    if (win && !win.isDestroyed() && open && loaded) {
      try { win.webContents.send('lucid-bar-level', Number(v) || 0); } catch (e) {}
    }
  }

  function hide() {
    stopDrag(false);
    waitShow = null;          // a hide before the page loaded must not reopen the bar on load
    if (win && !win.isDestroyed() && open) { try { win.hide(); } catch (e) {} }
    open = false;
  }

  function isOpen() { return open; }

  function resetPosition() {
    try { savePos(null); } catch (e) { say('reset save failed: ' + e.message); }
    if (!isOpen() || !win || win.isDestroyed()) return false;
    const [bw, bh] = win.getSize();
    const o = barOrigin(display().workArea, bw, bh, null);
    win.setPosition(o.x, o.y);
    return true;
  }

  function stopDrag(save) {
    if (dragTimer) { clearInterval(dragTimer); dragTimer = null; }
    if (save && grab && win && !win.isDestroyed()) {
      const rect = win.getBounds();
      const p = barFractions(screen.getDisplayMatching(rect), rect);
      if (p) { try { savePos(p); } catch (e) { say('drag save failed: ' + e.message); } }
    }
  }

  function onDragStart() {
    if (!win || win.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    const [x, y] = win.getPosition();
    grab = { dx: c.x - x, dy: c.y - y };
    clearInterval(dragTimer);
    dragTimer = setInterval(() => {
      if (!win || win.isDestroyed()) { stopDrag(false); return; }
      const cur = screen.getCursorScreenPoint();
      const [w, h] = win.getSize();
      const wa = screen.getDisplayNearestPoint(cur).workArea;
      // The window follows the cursor by its grab offset, clamped to the work area
      // under the pointer, so a drag can carry the bar to another screen.
      win.setPosition(
        clampInt(cur.x - grab.dx, wa.x, wa.x + wa.width - w),
        clampInt(cur.y - grab.dy, wa.y, wa.y + wa.height - h));
    }, DRAG_POLL_MS);
  }

  // The renderer's actions. drag-start / drag-end / size are host-owned and never
  // reach onAction (contract); everything else goes to the controller.
  function routeAction(a) {
    if (!a || typeof a !== 'object') return;
    switch (a.type) {
      case 'drag-start': onDragStart(); return;
      case 'drag-end': stopDrag(true); return;
      case 'size': {
        if (!win || win.isDestroyed() || !open) return;
        // Clamp to the bar's own screen, not the pointer's: after a drag the bar may
        // sit on another display, where the pointer (and activeDisplay) is elsewhere.
        const wa = screen.getDisplayMatching(win.getBounds()).workArea;
        const [ow, oh] = win.getSize();
        const nw = clampInt(Math.max(BAR.MIN_WIDTH, a.width || 0), 1, wa.width);
        const nh = clampInt(a.height || 0, 1, wa.height);
        if (nw === ow && nh === oh) return;
        // Grow upward and around the centre: the bottom edge stays put (#11).
        // One setBounds call: separate setSize + setPosition queue as two native
        // calls on Windows that can land out of order (measured: the height
        // update lost the race and the y drift compounded on every resize).
        const cx = win.getPosition()[0] + ow / 2;
        const x = clampInt(cx - nw / 2, wa.x, wa.x + wa.width - nw);
        const y = Math.max(wa.y, win.getPosition()[1] + oh - nh);
        win.setBounds({ x, y, width: nw, height: nh });
        return;
      }
      default:
        if (onAction) { try { onAction(a); } catch (e) { say('action failed: ' + e.message); } }
    }
  }

  return { show, setState, setLevel, hide, resetPosition, isOpen };
}

module.exports = { createBarWindow, barOrigin, barFractions };
